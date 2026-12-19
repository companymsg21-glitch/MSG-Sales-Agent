"""Sources: owned CSV, licensed OSM export, and an explicitly authorized Overpass instance."""
import csv, json, re
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from .db import clean

def read_csv(path):
    # Stream even large CSV files, keeping memory usage bounded.
    if not path.exists(): return
    with path.open(encoding="utf-8-sig",newline="") as f:
        yield from csv.DictReader(f)

OSM_FILTERS={
    "salon":"shop~\"^(hairdresser|beauty)$\"",
    "bakery":"shop=\"bakery\"",
    "clinic":"amenity~\"^(clinic|dentist|doctors)$\"",
    "restaurant":"amenity=\"restaurant\"",
    "coaching":"amenity~\"^(school|language_school|college)$\"",
}
def osm_rows(data, city="", category=""):
    result=[]
    for e in data.get("elements",[]):
        t=e.get("tags",{})
        if not t.get("name") or e.get("type") not in ("node","way","relation"): continue
        website=t.get("website") or t.get("contact:website") or ""
        # Website omission is NOT evidence that no website exists.
        result.append({"company":t["name"],"city":t.get("addr:city") or city,
            "category":category or t.get("shop") or t.get("amenity") or "",
            "website":website,"source_url":f"https://www.openstreetmap.org/{e['type']}/{int(e['id'])}",
            "signal":"website_listed" if website else "website_unlisted",
            "evidence":"OpenStreetMap listing reports a website." if website else "No website is listed in this source; actual website status is unknown.",
            "email":"","phone":""})
    return result

def retrieve(config):
    mode=config.get("DISCOVERY_PROVIDER","csv")
    if mode=="csv": return read_csv(config.path("CSV_PATH","data/leads.csv"))
    if mode=="osm_json":
        p=config.path("OSM_JSON_PATH","data/osm.json")
        return osm_rows(json.loads(p.read_text(encoding="utf-8")),category=config.get("OSM_CATEGORY","salon"))
    if mode=="overpass":
        config.require("OVERPASS_URL","OVERPASS_BBOX","OSM_CONTACT_EMAIL")
        url=config.get("OVERPASS_URL")
        if not url.startswith("https://"): raise ValueError("Authorized HTTPS Overpass endpoint required")
        parts=config.get("OVERPASS_BBOX").split(",")
        if len(parts)!=4: raise ValueError("OVERPASS_BBOX=south,west,north,east")
        s,w,n,e=map(float,parts)
        if not (-90<=s<n<=90 and -180<=w<e<=180 and n-s<=1 and e-w<=1):
            raise ValueError("Use a bounded region (max 1 degree per dimension)")
        cat=config.get("OSM_CATEGORY","salon")
        if cat not in OSM_FILTERS: raise ValueError("Unsupported category")
        expr=OSM_FILTERS[cat]
        query=f"[out:json][timeout:25];nwr[{expr}]({s},{w},{n},{e});out tags 100;"
        req=Request(url,data=urlencode({"data":query}).encode(),headers={
            "User-Agent":"MSG-Saathi-Sales-Agent/1.0 ("+config.get("OSM_CONTACT_EMAIL")+")",
            "Content-Type":"application/x-www-form-urlencoded"})
        with urlopen(req,timeout=35) as resp:
            raw=resp.read(3_000_001)
            if len(raw)>3_000_000: raise ValueError("Source result exceeds safe size limit")
        return osm_rows(json.loads(raw),category=cat)
    raise ValueError("Unknown DISCOVERY_PROVIDER")
