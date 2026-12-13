#!/usr/bin/env python3
"""Update monthly Russian CPI factors from the official Rosstat workbook.

Uses only Python's standard library. The source is sheet '01', row 5's
"к концу предыдущего месяца" block, never the annual or YTD blocks below it.
Run without arguments for live discovery; --workbook and --source-url allow
validation of an already downloaded official workbook without a network call.
"""
from __future__ import annotations

import argparse
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from html.parser import HTMLParser
import io
import json
from pathlib import Path, PurePosixPath
import re
import sys
import tempfile
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET
from zipfile import ZipFile

LANDING_URL = "https://rosstat.gov.ru/statistics/price/"
SOURCE_PATH = re.compile(r"/storage/mediabank/ipc_mes_(0?[1-9]|1[0-2])-(\d{4})\.xlsx", re.I)
MONTH_KEY = re.compile(r"\d{4}-(0[1-9]|1[0-2])")
NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
MONTH_NAMES = ("январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь")
DEFAULT_OUTPUT = Path(__file__).resolve().parents[1] / "data" / "cpi.json"


def previous_month(today: date) -> str:
    year, month = (today.year - 1, 12) if today.month == 1 else (today.year, today.month - 1)
    return f"{year:04d}-{month:02d}"


def official_url(url: str) -> bool:
    parts = urlsplit(url)
    return parts.scheme == "https" and parts.hostname in {"rosstat.gov.ru", "www.rosstat.gov.ru"} and not parts.username and not parts.password and parts.port in {None, 443}


def source_period(url: str) -> str:
    if not official_url(url):
        raise ValueError("CPI source must use HTTPS on rosstat.gov.ru")
    match = SOURCE_PATH.fullmatch(urlsplit(url).path)
    if not match:
        raise ValueError("Unrecognized official CPI workbook filename")
    return f"{int(match[2]):04d}-{int(match[1]):02d}"


class Links(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.urls: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() == "a":
            self.urls.extend(value for name, value in attrs if name.lower() == "href" and value)


def discover_source(html: str, today: date) -> str:
    links = Links()
    links.feed(html)
    candidates: dict[str, str] = {}
    for href in links.urls:
        url = urljoin(LANDING_URL, href)
        if not official_url(url) or not SOURCE_PATH.fullmatch(urlsplit(url).path):
            continue
        period = source_period(url)
        if period > previous_month(today):
            raise ValueError(f"Unexpected unpublished/future CPI workbook: {period}")
        # Strip tracking query strings and use one canonical official host.
        candidates[period] = "https://rosstat.gov.ru" + urlsplit(url).path
    if not candidates:
        raise ValueError("Official page has no recognized monthly CPI XLSX link")
    return candidates[max(candidates)]


def download(url: str, limit: int = 12_000_000) -> bytes:
    if not official_url(url):
        raise ValueError("Refusing non-Rosstat download")
    request = Request(url, headers={"User-Agent": "Mozilla/5.0 (CPI updater; public statistics)", "Accept": "*/*"})
    with urlopen(request, timeout=40) as response:
        if response.status != 200 or not official_url(response.url):
            raise ValueError("Unexpected HTTP status or redirect outside Rosstat")
        payload = response.read(limit + 1)
    if not payload or len(payload) > limit:
        raise ValueError("Empty or oversized Rosstat response")
    return payload


def _xml(archive: ZipFile, path: str) -> ET.Element:
    payload = archive.read(path)
    if b"<!DOCTYPE" in payload.upper() or b"<!ENTITY" in payload.upper():
        raise ValueError("Unexpected XML entity/doctype in workbook")
    return ET.fromstring(payload)


def workbook_cells(payload: bytes) -> dict[str, str]:
    with ZipFile(io.BytesIO(payload)) as archive:
        info = archive.infolist()
        if len(info) > 2000 or sum(item.file_size for item in info) > 64_000_000:
            raise ValueError("Workbook archive exceeds safe size")
        workbook = _xml(archive, "xl/workbook.xml")
        sheets = workbook.findall("s:sheets/s:sheet", NS)
        selected = [sheet for sheet in sheets if sheet.get("name") == "01"]
        if len(selected) != 1:
            raise ValueError("Expected exactly one CPI sheet named '01'")
        relationship = selected[0].get("{" + REL_NS + "}id")
        relationships = _xml(archive, "xl/_rels/workbook.xml.rels")
        targets = [item for item in relationships if item.get("Id") == relationship]
        if len(targets) != 1 or targets[0].get("TargetMode") == "External":
            raise ValueError("Invalid CPI sheet relationship")
        target = targets[0].get("Target", "")
        sheet_path = PurePosixPath(target.lstrip("/")) if target.startswith("/") else PurePosixPath("xl") / target
        if ".." in sheet_path.parts or not str(sheet_path).startswith("xl/worksheets/"):
            raise ValueError("Unexpected CPI sheet path")
        strings: list[str] = []
        if "xl/sharedStrings.xml" in archive.namelist():
            strings = ["".join(node.itertext()) for node in _xml(archive, "xl/sharedStrings.xml")]
        sheet = _xml(archive, str(sheet_path))
        cells: dict[str, str] = {}
        for cell in sheet.findall("s:sheetData/s:row/s:c", NS):
            reference = cell.get("r", "")
            # Only the title, year header, and twelve month-on-month rows matter.
            address = re.fullmatch(r"([A-Z]+)(\d+)", reference)
            if not address or int(address[2]) > 17:
                continue
            if cell.find("s:f", NS) is not None:
                raise ValueError("Unexpected formula in CPI source block")
            value = cell.find("s:v", NS)
            text = "" if value is None else value.text or ""
            cell_type = cell.get("t", "n")
            if cell_type == "s":
                try:
                    text = strings[int(text)]
                except (ValueError, IndexError) as error:
                    raise ValueError("Invalid workbook shared string") from error
            elif cell_type == "inlineStr":
                text = "".join(node.text or "" for node in cell.findall("s:is//s:t", NS))
            elif cell_type not in {"n", "str"}:
                raise ValueError("Unexpected workbook cell type")
            if reference in cells:
                raise ValueError("Duplicate cell in source worksheet")
            cells[reference] = text.strip()
        return cells


def validate_months(months: dict, today: date) -> None:
    if not isinstance(months, dict) or not months:
        raise ValueError("CPI monthly series is missing or empty")
    if any(not isinstance(month, str) or not MONTH_KEY.fullmatch(month) for month in months):
        raise ValueError("Invalid CPI month key")
    ordered = sorted(months)
    if ordered[0] != "2000-01" or ordered[-1] > previous_month(today):
        raise ValueError("CPI series must start in 2000-01 and contain only completed months")
    end_year, end_month = map(int, ordered[-1].split("-"))
    expected = [f"{2000 + index // 12:04d}-{index % 12 + 1:02d}" for index in range((end_year - 2000) * 12 + end_month)]
    if ordered != expected:
        raise ValueError("CPI monthly series has gaps")
    for factor in months.values():
        if isinstance(factor, bool) or not isinstance(factor, (float, int)) or not .5 <= factor <= 2:
            raise ValueError("Implausible monthly CPI factor; expected approximately 1, not 100 or an annual rate")


def parse_workbook(payload: bytes, source: str, today: date) -> dict:
    expected_end = source_period(source)
    if expected_end > previous_month(today):
        raise ValueError("Workbook filename describes an incomplete/future month")
    cells = workbook_cells(payload)
    title = cells.get("A1", "").lower()
    if "индексы потребительских цен" not in title or "российской федерации" not in title:
        raise ValueError("Wrong CPI sheet title or geography")
    label = " ".join(cells.get("A5", "").lower().split())
    if label != "к концу предыдущего месяца":
        raise ValueError("Wrong CPI basis: expected month over previous month")
    for offset, name in enumerate(MONTH_NAMES, 6):
        if cells.get(f"A{offset}", "").lower() != name:
            raise ValueError(f"Wrong month order in row {offset}")
    years: dict[int, str] = {}
    for reference, value in cells.items():
        match = re.fullmatch(r"([A-Z]+)4", reference)
        if not match or match[1] == "A" or not value:
            continue
        if not re.fullmatch(r"\d{4}", value):
            raise ValueError("Unrecognized year header in CPI worksheet")
        year = int(value)
        if year >= 2000:
            if year in years:
                raise ValueError("Duplicate CPI year header")
            years[year] = match[1]
    if not years or sorted(years) != list(range(2000, max(years) + 1)):
        raise ValueError("Missing CPI year columns")
    months: dict[str, float] = {}
    for year, column in sorted(years.items()):
        for month in range(1, 13):
            text = cells.get(f"{column}{month + 5}", "")
            if not text:
                continue
            try:
                index = Decimal(text.replace(",", "."))
            except InvalidOperation as error:
                raise ValueError(f"Invalid CPI value for {year}-{month:02d}") from error
            if not index.is_finite() or not Decimal(50) <= index <= Decimal(200):
                raise ValueError(f"Implausible monthly CPI index for {year}-{month:02d}")
            months[f"{year:04d}-{month:02d}"] = float(round(index / Decimal(100), 10))
    validate_months(months, today)
    if max(months) != expected_end:
        raise ValueError("Workbook latest populated month does not match its filename")
    return {"source": source, "months": months}


def save_dataset(dataset: dict, output: Path, today: date) -> bool:
    validate_months(dataset["months"], today)
    if source_period(dataset["source"]) != max(dataset["months"]):
        raise ValueError("CPI source filename does not match the final month")
    if output.exists():
        previous = json.loads(output.read_text(encoding="utf-8"))
        validate_months(previous.get("months"), today)
        if not set(previous["months"]).issubset(dataset["months"]):
            raise ValueError("Refusing CPI history truncation; existing file remains unchanged")
        if previous == dataset:
            return False
    encoded = json.dumps(dataset, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=output.parent, delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(encoded)
        temporary.replace(output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return True


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workbook", type=Path, help="Use an already downloaded workbook")
    parser.add_argument("--source-url", help="Official source URL (required with --workbook)")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args(argv)
    if bool(args.workbook) != bool(args.source_url):
        parser.error("--workbook and --source-url must be supplied together")
    today = datetime.now(timezone.utc).date()
    try:
        source = args.source_url or discover_source(download(LANDING_URL).decode("utf-8"), today)
        payload = args.workbook.read_bytes() if args.workbook else download(source)
        dataset = parse_workbook(payload, source, today)
        changed = save_dataset(dataset, args.output, today)
        print(f"CPI {'updated' if changed else 'unchanged'}: {len(dataset['months'])} months through {max(dataset['months'])}; source={source}")
        return 0
    except Exception as error:
        print(f"CPI update failed; existing data preserved: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
