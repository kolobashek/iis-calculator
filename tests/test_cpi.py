"""Offline checks for the official monthly CPI ingestion contract."""
from datetime import date
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET
from zipfile import ZipFile

MODULE_PATH = Path(__file__).resolve().parents[1] / "tools" / "update-cpi.py"
SPEC = importlib.util.spec_from_file_location("update_cpi", MODULE_PATH)
cpi = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cpi)
NS = cpi.NS["s"]
TODAY = date(2001, 2, 1)


def sample_months(last=13):
    values = {f"{2000 + i // 12}-{i % 12 + 1:02d}": "100.5" for i in range(last)}
    values["2000-01"] = "102.3"
    if last >= 8:
        values["2000-08"] = "99.92"
    return values


def source(month="2001-01"):
    year, number = month.split("-")
    return f"https://rosstat.gov.ru/storage/mediabank/ipc_mes_{number}-{year}.xlsx"


def workbook(values, *, basis="к концу предыдущего месяца", month_names=cpi.MONTH_NAMES, sheet_name="01", formula=False):
    q = lambda name: "{" + NS + "}" + name
    root = ET.Element(q("worksheet"))
    sheet_data = ET.SubElement(root, q("sheetData"))
    rows = {}

    def cell(reference, value, textual=False):
        row_number = int("".join(c for c in reference if c.isdigit()))
        row = rows.setdefault(row_number, ET.Element(q("row"), r=str(row_number)))
        node = ET.SubElement(row, q("c"), r=reference, t="inlineStr" if textual else "n")
        if textual:
            ET.SubElement(ET.SubElement(node, q("is")), q("t")).text = value
        else:
            ET.SubElement(node, q("v")).text = str(value)
        if formula and reference == "B6":
            ET.SubElement(node, q("f")).text = "100+2.3"

    cell("A1", "Индексы потребительских цен на товары и услуги по Российской Федерации", True)
    cell("A5", basis, True)
    for row, name in enumerate(month_names, 6):
        cell(f"A{row}", name, True)
    years = sorted({int(month[:4]) for month in values})
    for index, year in enumerate(years):
        column = chr(ord("B") + index)
        cell(column + "4", year)
        for month in range(1, 13):
            if (key := f"{year}-{month:02d}") in values:
                cell(column + str(month + 5), values[key])
    for _, row in sorted(rows.items()):
        sheet_data.append(row)
    output = io.BytesIO()
    with ZipFile(output, "w") as archive:
        archive.writestr("xl/workbook.xml", f'<workbook xmlns="{NS}" xmlns:r="{cpi.REL_NS}"><sheets><sheet name="Contents" sheetId="1" r:id="rId1"/><sheet name="{sheet_name}" sheetId="2" r:id="rId7"/></sheets></workbook>')
        archive.writestr("xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId7" Target="worksheets/sheet7.xml"/></Relationships>')
        archive.writestr("xl/worksheets/sheet1.xml", f'<worksheet xmlns="{NS}"/>')
        archive.writestr("xl/worksheets/sheet7.xml", ET.tostring(root, encoding="utf-8"))
    return output.getvalue()


class CpiTests(unittest.TestCase):
    def test_correct_factors_and_sheet_relationship(self):
        data = cpi.parse_workbook(workbook(sample_months()), source(), TODAY)
        self.assertEqual(len(data["months"]), 13)
        self.assertEqual(data["months"]["2000-01"], 1.023)
        self.assertEqual(data["months"]["2000-08"], .9992)
        self.assertEqual(data["months"]["2001-01"], 1.005)

    def test_discovers_newest_official_link_only(self):
        html = '<a href="/storage/mediabank/ipc_mes_12-2000.xlsx">old</a><a href="https://evil.example/storage/mediabank/ipc_mes_01-2001.xlsx">bad</a><a href="/storage/mediabank/ipc_mes_01-2001.xlsx?download=1">new</a>'
        self.assertEqual(cpi.discover_source(html, TODAY), source())
        with self.assertRaises(ValueError):
            cpi.discover_source('<a href="https://evil.example/storage/mediabank/ipc_mes_01-2001.xlsx">bad</a>', TODAY)

    def test_missing_or_changed_page_fails_closed(self):
        with self.assertRaises(ValueError):
            cpi.discover_source("<html>Maintenance or login required</html>", TODAY)

    def test_rejects_incomplete_month_source_and_data(self):
        with self.assertRaises(ValueError):
            cpi.discover_source('<a href="/storage/mediabank/ipc_mes_02-2001.xlsx">future</a>', TODAY)
        with self.assertRaises(ValueError):
            cpi.parse_workbook(workbook(sample_months(14)), source("2001-02"), TODAY)

    def test_missing_month_is_not_interpolated(self):
        values = sample_months()
        del values["2000-04"]
        with self.assertRaisesRegex(ValueError, "gaps"):
            cpi.parse_workbook(workbook(values), source(), TODAY)

    def test_wrong_basis_or_month_order_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "basis"):
            cpi.parse_workbook(workbook(sample_months(), basis="к декабрю предыдущего года"), source(), TODAY)
        names = list(cpi.MONTH_NAMES)
        names[0], names[1] = names[1], names[0]
        with self.assertRaisesRegex(ValueError, "month order"):
            cpi.parse_workbook(workbook(sample_months(), month_names=names), source(), TODAY)

    def test_wrong_sheet_or_cached_formula_rejected(self):
        with self.assertRaisesRegex(ValueError, "sheet named"):
            cpi.parse_workbook(workbook(sample_months(), sheet_name="02"), source(), TODAY)
        with self.assertRaisesRegex(ValueError, "formula"):
            cpi.parse_workbook(workbook(sample_months(), formula=True), source(), TODAY)

    def test_filename_must_match_last_populated_month(self):
        with self.assertRaisesRegex(ValueError, "filename"):
            cpi.parse_workbook(workbook(sample_months(12)), source(), TODAY)

    def test_invalid_factors_fail_closed(self):
        for invalid in ["NaN", "Infinity", "0", "300", "not available", "1.023"]:
            values = sample_months()
            values["2000-01"] = invalid
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                cpi.parse_workbook(workbook(values), source(), TODAY)

    def test_untrusted_source_url_rejected(self):
        for url in ["https://example.com/storage/mediabank/ipc_mes_01-2001.xlsx", "http://rosstat.gov.ru/storage/mediabank/ipc_mes_01-2001.xlsx", "https://rosstat.gov.ru@evil.example/storage/mediabank/ipc_mes_01-2001.xlsx"]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                cpi.source_period(url)

    def test_history_cannot_be_truncated_and_existing_bytes_remain(self):
        long = cpi.parse_workbook(workbook(sample_months()), source(), TODAY)
        short = cpi.parse_workbook(workbook(sample_months(12)), source("2000-12"), TODAY)
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "cpi.json"
            self.assertTrue(cpi.save_dataset(long, output, TODAY))
            original = output.read_bytes()
            with self.assertRaisesRegex(ValueError, "truncation"):
                cpi.save_dataset(short, output, TODAY)
            self.assertEqual(output.read_bytes(), original)

    def test_identical_data_does_not_rewrite_or_add_fetch_timestamp(self):
        data = cpi.parse_workbook(workbook(sample_months()), source(), TODAY)
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "cpi.json"
            self.assertTrue(cpi.save_dataset(data, output, TODAY))
            before = output.stat().st_mtime_ns
            self.assertFalse(cpi.save_dataset(data, output, TODAY))
            self.assertEqual(output.stat().st_mtime_ns, before)
            self.assertEqual(set(json.loads(output.read_text())), {"source", "months"})

    def test_official_revision_with_complete_history_is_retained(self):
        data = cpi.parse_workbook(workbook(sample_months()), source(), TODAY)
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "cpi.json"
            cpi.save_dataset(data, output, TODAY)
            data["months"]["2000-01"] = 1.024
            self.assertTrue(cpi.save_dataset(data, output, TODAY))
            self.assertEqual(json.loads(output.read_text())["months"]["2000-01"], 1.024)


if __name__ == "__main__":
    unittest.main()
