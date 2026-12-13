-- QUIK Desktop 13.3 / QLua 5.3 or 5.4. Save as UTF-8 without BOM.
-- Local, read-only snapshot. No orders, credentials, network or external modules.
local running = true
local boards = {"TQBR", "TQIF", "TQTF", "TQOB", "TQCB"}
local function number(v)
    local n = tonumber(v)
    if n and n == n and math.abs(n) < math.huge then return n end
end
local function trim(s) return (tostring(s or ""):match("^%s*(.-)%s*$")) end
local function rub(s)
    s = trim(s):upper()
    return s == "SUR" or s == "RUB" or s == "RUR"
end
local function date(d)
    if d and number(d.year) and number(d.month) and number(d.day)
        and d.year >= 2000 and d.month >= 1 and d.month <= 12 and d.day >= 1 and d.day <= 31 then
        return string.format("%04d-%02d-%02d",d.year,d.month,d.day)
    end
end

-- Terminal labels can be Windows-1251. Keep valid UTF-8 and convert Cyrillic otherwise.
local function label(s)
    s = trim(s)
    if utf8.len(s) then return s end
    return (s:gsub("[\128-\255]",function(c)
        local b = string.byte(c)
        if b >= 192 then return utf8.char(1040+b-192) end
        return ({[168]="Ё",[184]="ё",[171]="«",[187]="»",[185]="№",[150]="–",[151]="—"})[b] or "?"
    end))
end
local function quote(s)
    return '"'..s:gsub('[%z\1-\31"\\]',function(c) return string.format("\\u%04x",c:byte()) end)..'"'
end
-- All keys are fixed below. Empty tables in the exported schema are arrays.
local function json(v)
    if v == nil or v == false then return "null" end
    if type(v) == "string" then return quote(v) end
    if type(v) == "number" then
        assert(number(v))
        return (string.format("%.15g",v):gsub(",","."))
    end
    local items = {}
    if #v > 0 or next(v) == nil then
        for i,item in ipairs(v) do items[i] = json(item) end
        return "["..table.concat(items,",").."]"
    end
    for k,item in pairs(v) do items[#items+1] = quote(k)..":"..json(item) end
    table.sort(items)
    return "{"..table.concat(items,",").."}"
end
local function masked(code)
    -- Stable local identifier, not encryption. Never write the original account code.
    local a,b = 17,97
    for i=1,#code do
        a = (a*131 + code:byte(i)) % 2147483647
        b = (b*257 + code:byte(i)) % 2147483629
    end
    local hint = #code >= 5 and (code:sub(1,1).."***"..code:sub(-2)) or "***"
    return string.format("quik-%08x%08x",a,b),label(hint)
end
local function scan(name,fn)
    local n = assert(number(getNumberOf(name)))
    assert(n >= 0)
    for i=0,n-1 do
        assert(running)
        fn(assert(getItem(name,i)))
    end
    -- If a table changed while reading, retry on the next pass.
    assert(getNumberOf(name) == n)
end
local function warn(account,s)
    for _,v in ipairs(account.warnings) do if v == s then return end end
    table.insert(account.warnings,s)
end
local function priority(kind)
    -- Tx is the final planned position. Otherwise take the latest available
    -- date / settlement term. Negative kinds are internal technical limits.
    local n = number(kind)
    if n and n >= 0 then return n == 365 and math.huge or n end
end
local function putLimit(t,key,row)
    local rank = priority(row.limit_kind)
    if not rank then return end
    local prev = t[key]
    if not prev or rank > prev.rank then
        t[key] = {rank=rank,row=row}
    elseif rank == prev.rank and row.currentbal ~= prev.row.currentbal then
        error("Changing limit")
    end
end
local function instrument(symbol,board)
    for _,class in ipairs(boards) do
        if board == nil or board == class then
            local ok,info = pcall(getSecurityInfo,class,symbol)
            if ok and info and info.code == symbol and info.class_code == class then
                local kind = "other"
                if class == "TQOB" or class == "TQCB" then kind = "bond"
                elseif class ~= "TQBR" or trim(info.cfi_code):sub(1,1) == "C" then kind = "fund"
                elseif trim(info.cfi_code):sub(1,1) == "E" then kind = "stock" end
                local name = label(info.short_name or info.name)
                return {symbol=symbol,isin=label(info.isin_code),name=name ~= "" and name or symbol,type=kind},info
            end
        end
    end
end
local function param(info,key)
    local ok,r = pcall(getParamEx,info.class_code,info.code,key)
    if ok and r and tonumber(r.result) == 1 then return number(r.param_value) end
end
local function holding(account,symbol,quantity)
    local h,info = instrument(symbol)
    h = h or {symbol=symbol,name=symbol,isin="",type="other"}
    local price = info and param(info,"LAST")
    if h.type == "bond" and price then
        local face,accrued = number(info.face_value),param(info,"ACCRUEDINT")
        if rub(info.face_unit) and face and face > 0 and accrued and accrued >= 0 and price > 0 then
            price = price * face/100 + accrued
            warn(account,"Рублёвые облигации оценены с НКД.")
        else price = nil end
    end
    if not price or price <= 0 then
        price = nil
        warn(account,"Для части позиций нет надёжной цены в рублях. Проверьте таблицу текущих торгов QUIK.")
    end
    h.quantity,h.price,h.value = quantity,price or false,price and price*quantity or false
    table.insert(account.holdings,h)
end
local function trade(account,r)
    local flags = number(r.flags)
    if flags and math.floor(flags/16)%2 == 1 then return end
    local symbol = trim(r.sec_code)
    local h,info = instrument(symbol,r.class_code)
    local lot,qty = info and number(info.lot_size),number(r.qty)
    local day,value = date(r.datetime),number(r.value)
    if not (flags and day and number(r.trade_num) and r.trade_num > 0 and h
        and (not r.kind or r.kind == 1) and lot and lot > 0 and qty and qty > 0
        and value and value > 0 and rub(r.settle_currency)
        and (trim(r.trade_currency) == "" or rub(r.trade_currency))) then
        warn(account,"Часть сделок пропущена. Полная история доступна в отчёте брокера.")
        return
    end
    -- A broker may include exchange charges in its own commission field.
    -- Only a reconciled broker statement can supply a reliable total.
    warn(account,"Итоговые комиссии доступны в отчёте брокера.")
    local quantity = qty*lot
    table.insert(account.trades,{id=string.format("%d",r.trade_num),date=day,symbol=symbol,name=h.name,
        side=math.floor(flags/4)%2 == 1 and "sell" or "buy",quantity=quantity,
        price=value/quantity,amount=value,fee=false})
end

local function snapshot()
    local all,accounts = {},{}
    local function forClient(r)
        local code = trim(r.client_code)
        if code == "" then return nil end
        if not all[code] then
            local id,hint = masked(code)
            all[code] = {depo={},money={},out={accountId=id,accountHint=hint,holdings={},trades={},cash=false,warnings={}}}
        end
        return all[code]
    end
    scan("depo_limits",function(r)
        local a = forClient(r)
        local symbol = trim(r.sec_code)
        if a and symbol ~= "" then
            putLimit(a.depo,table.concat({trim(r.firmid),trim(r.trdaccid),symbol},"\0"),r)
        end
    end)
    scan("money_limits",function(r)
        local a = forClient(r)
        if a and rub(r.currcode) then putLimit(a.money,trim(r.firmid).."\0"..trim(r.tag),r) end
    end)
    scan("trades",function(r)
        local a = forClient(r)
        if a then trade(a.out,r) end
    end)
    for _,a in pairs(all) do
        local out,quantity = a.out,{}
        for _,v in pairs(a.depo) do
            local symbol = label(v.row.sec_code)
            quantity[symbol] = (quantity[symbol] or 0) + assert(number(v.row.currentbal))
        end
        for symbol,qty in pairs(quantity) do if qty ~= 0 then holding(out,symbol,qty) end end
        local key,cash = next(a.money)
        if key and not next(a.money,key) then out.cash = number(cash.row.currentbal) or false end
        if out.cash == false then warn(out,"Нет однозначного остатка рублей в QUIK. Проверьте денежные позиции.") end
        table.sort(out.holdings,function(x,y) return x.symbol < y.symbol end)
        if next(a.depo) or next(a.money) or #out.trades > 0 then table.insert(accounts,out) end
    end
    table.sort(accounts,function(x,y) return x.accountId < y.accountId end)
    assert(#accounts > 0 and isConnected() == 1 and running)
    return json({version=1,asOf=date(getTradeDate()) or os.date("%Y-%m-%d"),
        updatedAt=os.date("%Y-%m-%dT%H:%M:%S"),updatedAtUtc=os.date("!%Y-%m-%dT%H:%M:%SZ"),accounts=accounts})
end

local function refresh()
    if isConnected() ~= 1 then return end
    local bytes = snapshot()
    -- Keep the same file handle target for browser permissions. Write a complete
    -- pre-encoded buffer; readers should retain the last valid snapshot on error.
    local file = assert(io.open(getScriptPath().."\\portfolio-quik.json","wb"))
    local written = file:write(bytes)
    local closed = file:close()
    assert(written and closed)
end

function OnStop()
    running = false
    return 5000
end

function main()
    local failed = false
    while running do
        local ok = pcall(refresh)
        if not ok and not failed and running then
            message("Portfolio: export paused. Check QUIK data and folder permissions. Will retry.",2)
        end
        failed = not ok
        for i=1,25 do if not running then return end sleep(200) end
    end
end
