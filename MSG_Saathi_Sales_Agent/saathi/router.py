"""Explicit business sender routes. Never rotate/fail over on a block or opt-out."""
import json,re
from .config import Config

EMAIL_KEYS=("SMTP_HOST","SMTP_PORT","SMTP_MODE","SMTP_USER","SMTP_PASSWORD","FROM_EMAIL","REPLY_TO",
            "IMAP_HOST","IMAP_USER","IMAP_PASSWORD")
WA_KEYS=("WA_ACCESS_TOKEN","WA_PHONE_NUMBER_ID","WA_API_VERSION","WA_TEMPLATE_NAME","WA_TEMPLATE_LANGUAGE")

class Router:
    def __init__(self,c):
        self.c=c
        self.enabled=c.yes("MULTI_SENDER")
        self.profiles={}
        if not self.enabled:return
        path=c.path("SENDER_PROFILES_PATH","data/sender_profiles.json")
        if not path.is_file():raise ValueError("Configure sender profiles before enabling MULTI_SENDER")
        doc=json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(doc,list) or len(doc)>15:raise ValueError("Invalid profile file")
        for p in doc:
            key=p.get("id","");prefix=p.get("prefix","");channel=p.get("channel","")
            if not re.fullmatch(r"[a-z][a-z0-9_-]{0,30}",key) or key in self.profiles:
                raise ValueError("Invalid or duplicate sender ID")
            if not re.fullmatch(r"[A-Z][A-Z0-9_]{0,30}",prefix) or channel not in ("email","whatsapp"):
                raise ValueError("Invalid prefix or channel")
            if not p.get("purpose"):raise ValueError("Every sender must have a legitimate business purpose")
            categories=p.get("categories",[])
            if not isinstance(categories,list) or any(not isinstance(x,str) or not x.strip() or "*" in x for x in categories):
                raise ValueError("Automatic routing categories must be explicit strings, not wildcards")
            self.profiles[key]=p
    def profile_config(self,key):
        p=self.profiles[key]
        keys=EMAIL_KEYS if p["channel"]=="email" else WA_KEYS
        # Never inherit another mailbox's credentials. All profile-specific values must be explicit.
        values={k:self.c.get(p["prefix"]+"_"+k) for k in keys}
        if p["channel"]=="email":
            values["SMTP_PORT"]=values["SMTP_PORT"] or "587"
            values["SMTP_MODE"]=values["SMTP_MODE"] or "starttls"
        else:
            values["WA_TEMPLATE_LANGUAGE"]=values["WA_TEMPLATE_LANGUAGE"] or "en_US"
        return Config({**self.c.values,**values})
    def assign(self,db,lead_id,channel,key):
        if not self.enabled:raise ValueError("Enable configured MULTI_SENDER first")
        p=self.profiles.get(key)
        if not p or p["channel"]!=channel:raise ValueError("Profile/channel mismatch")
        lead=db.one("SELECT * FROM leads WHERE id=?",(lead_id,))
        if not lead or lead["demo"] or lead["suppression"]:raise ValueError("Lead unavailable")
        old=db.one("SELECT profile FROM routes WHERE lead_id=? AND channel=?",(lead_id,channel))
        attempted=db.one("SELECT sender_profile FROM messages WHERE lead_id=? AND channel=? AND status IN ('sending','sent','uncertain') ORDER BY id LIMIT 1",(lead_id,channel))
        if attempted and attempted["sender_profile"]!=key:
            raise ValueError("Sender locked after delivery attempt; no automatic identity switching")
        with db.tx() as conn:
            conn.execute("INSERT INTO routes(lead_id,channel,profile) VALUES(?,?,?) ON CONFLICT(lead_id,channel) DO UPDATE SET profile=excluded.profile",(lead_id,channel,key))
        db.audit("sender_route",f"{channel}: {key}",lead_id)
    def resolve(self,db,lead_id,channel):
        if not self.enabled:return "primary",self.c
        route=db.one("SELECT profile FROM routes WHERE lead_id=? AND channel=?",(lead_id,channel))
        key=route["profile"] if route else ""
        if not route and self.c.yes("AUTO_ASSIGN_ROUTES"):
            lead=db.one("SELECT * FROM leads WHERE id=?",(lead_id,))
            category=(lead["category"] or "").strip().casefold() if lead else ""
            possible=[i for i,p in self.profiles.items() if p["channel"]==channel and category and
                      category in [k.strip().casefold() for k in p.get("categories",[])]]
            if len(possible)==1:
                key=possible[0]
                self.assign(db,lead_id,channel,key)
        p=self.profiles.get(key)
        if not p or p["channel"]!=channel:raise ValueError("No explicit authorized sender route")
        return key,self.profile_config(key)
    def email_inboxes(self):
        if not self.enabled:
            if self.c.get("IMAP_HOST"):yield "primary",self.c
            return
        for key,p in self.profiles.items():
            if p["channel"]=="email":
                conf=self.profile_config(key)
                if conf.get("IMAP_HOST"):yield key,conf
