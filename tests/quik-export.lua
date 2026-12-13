-- From repository root: lua tests/quik-export.lua
-- Simulate QUIK with two accounts, duplicate settlement horizons and mixed boards.
local online,failed,writes,notifications,bytes = true,false,0,0,""
local clientA,clientB = "S123456","4123456"
local tables = {
    depo_limits={
        {client_code=clientA,sec_code="SHARE",currentbal=20,limit_kind=0},
        {client_code=clientA,sec_code="SHARE",currentbal=30,limit_kind=1},
        {client_code=clientA,sec_code="SHARE",currentbal=40,limit_kind=365},
        {client_code=clientA,sec_code="SHARE",currentbal=999,limit_kind=-1},
        {client_code=clientA,sec_code="SOLD",currentbal=20,limit_kind=0},
        {client_code=clientA,sec_code="SOLD",currentbal=0,limit_kind=1},
        {client_code=clientB,sec_code="FUND",currentbal=8,limit_kind=20261201},
        {client_code=clientB,sec_code="FUND",currentbal=18,limit_kind=20261202},
        {client_code=clientB,sec_code="BOND",currentbal=3,limit_kind=1},
        {client_code=clientB,sec_code="FXBOND",currentbal=4,limit_kind=1},
        {client_code=clientB,sec_code="UNKNOWN",currentbal=1,limit_kind=1}
    },
    money_limits={
        {client_code=clientA,currcode="SUR",tag="EQ",limit_kind=0,currentbal=1200},
        {client_code=clientA,currcode="SUR",tag="EQ",limit_kind=365,currentbal=150},
        {client_code=clientA,currcode="USD",tag="EQ",limit_kind=365,currentbal=999},
        {client_code=clientB,currcode="RUB",tag="EQ",limit_kind=1,currentbal=100},
        {client_code=clientB,currcode="RUB",tag="OTHER",limit_kind=1,currentbal=200}
    },
    trades={}
}
local day = {year=2026,month=12,day=1}
local originalDate = os.date
os.date=function(format,...)
    if format=="%Y-%m-%dT%H:%M:%S" then return "2026-12-01T19:00:00" end
    if format=="!%Y-%m-%dT%H:%M:%SZ" then return "2026-12-01T12:00:00Z" end
    return originalDate(format,...)
end
for i,flags in ipairs({0,4,16,0,4}) do
    tables.trades[i] = {trade_num=1234567890123456+i,client_code=clientA,flags=flags,datetime=day,
        class_code="TQBR",sec_code="SHARE",qty=2,kind=i==4 and 11 or 1,value=500,
        settle_currency=i==5 and "USD" or "SUR",broker_comission=1,exchange_comission=.5,
        tech_center_comission=.25,clearing_comission=.5,broker_comission_currency="SUR",ts_commission_currency="SUR"}
end
function getNumberOf(name) return #tables[name] end
function getItem(name,i) if not failed then return tables[name][i+1] end end
function getSecurityInfo(board,symbol)
    if symbol=="UNKNOWN" then return nil end
    local bond=symbol:find("BOND",1,true)
    if board~=(bond and "TQCB" or "TQBR") then return nil end
    return {code=symbol,class_code=board,cfi_code=symbol=="FUND" and "CXXXX" or "EXXXX",
        face_unit=symbol=="FXBOND" and "USD" or "SUR",face_value=1000,lot_size=10,
        short_name=symbol=="SHARE" and string.char(192,193,194)..'"\\' or symbol}
end
function getParamEx(board,symbol,field)
    return {result="1",param_value=field=="ACCRUEDINT" and "10" or (board=="TQCB" and "95" or "25")}
end
function getScriptPath() return "local-folder" end
function getTradeDate() return day end
function isConnected() return online and 1 or 0 end
function message() notifications=notifications+1 end
function sleep() OnStop() end
io.open=function(filename,mode)
    assert(filename=="local-folder\\portfolio-quik.json" and mode=="wb")
    return {write=function(self,s) bytes=s; writes=writes+1; return self end,close=function() return true end}
end
local function cycle() dofile("quik/portfolio.lua"); main() end
cycle()
assert(writes==1 and notifications==0)
local function has(s) assert(bytes:find(s,1,true),s) end
has('"asOf":"2026-12-01"')
has('"updatedAt":"2026-12-01T19:00:00"')
has('"updatedAtUtc":"2026-12-01T12:00:00Z"')
has('"accountHint":"S***56"')
has('"accountHint":"4***56"')
assert(not bytes:find(clientA,1,true) and not bytes:find(clientB,1,true))
has('"cash":150')
has('"cash":null')
has('"quantity":40,"symbol":"SHARE","type":"stock","value":1000')
has('"quantity":18,"symbol":"FUND","type":"fund","value":450')
has('"price":960,"quantity":3,"symbol":"BOND","type":"bond","value":2880')
has('"price":null,"quantity":4,"symbol":"FXBOND"')
has('"price":null,"quantity":1,"symbol":"UNKNOWN"')
has('"id":"1234567890123457"')
has('"quantity":20,"side":"buy"')
has('"quantity":20,"side":"sell"')
has('"fee":null')
assert(utf8.len(bytes))
has('АБВ\\u0022\\u005c')
assert(not bytes:find("SOLD",1,true))
assert(select(2,bytes:gsub('"side":',''))==2)
online=false; cycle(); assert(writes==1)
online=true; failed=true; cycle(); assert(writes==1 and notifications==1)
return bytes
