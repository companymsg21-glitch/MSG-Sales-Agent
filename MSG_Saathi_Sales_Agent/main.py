import argparse, json, time, sys, hashlib, webbrowser
from pathlib import Path
from saathi.config import Config, ROOT
from saathi.db import DB,now
from saathi.discovery import read_csv
from saathi.pipeline import cycle,qualify
from saathi.messaging import dispatch,eligible,open_draft
from saathi.replies import record,poll_imap
from saathi.report import report,export,metrics
from saathi.router import Router

def parse():
    p=argparse.ArgumentParser(description="MSG Saathi Sales Agent | local-first CRM")
    sub=p.add_subparsers(dest="cmd",required=True)
    demo=sub.add_parser("demo",help="Run simulated records; no live sending")
    run=sub.add_parser("run",help="Run pipeline continuously or once")
    run.add_argument("--once",action="store_true");run.add_argument("--live",action="store_true")
    imp=sub.add_parser("import",help="Import licensed, authorized CSV leads");imp.add_argument("path");imp.add_argument("--with-consent",action="store_true",help="Trust explicitly verified consent proof columns from an authorized CRM export")
    consent=sub.add_parser("consent",help="Record real consent proof")
    consent.add_argument("id",type=int);consent.add_argument("channel",choices=["email","whatsapp"]);consent.add_argument("proof")
    approve=sub.add_parser("approve",help="Approve reviewed draft");approve.add_argument("id",type=int)
    send=sub.add_parser("send",help="Process approved messages");send.add_argument("--live",action="store_true")
    rep=sub.add_parser("reply",help="Record a real inbound reply");rep.add_argument("id",type=int);rep.add_argument("channel",choices=["email","whatsapp","manual"]);rep.add_argument("body");rep.add_argument("--ref")
    status=sub.add_parser("status",help="Record independently verified sales outcome")
    status.add_argument("id",type=int);status.add_argument("stage",choices=["meeting_booked","closed_won","closed_lost","later","needs_review"])
    status.add_argument("--proof",required=True)
    bant=sub.add_parser("bant",help="Record observed BANT evidence")
    bant.add_argument("id",type=int);bant.add_argument("dimension",choices=["budget","authority","need","timeline"]);bant.add_argument("--proof",required=True)
    stop=sub.add_parser("stop",help="Add to do-not-contact list");stop.add_argument("id",type=int)
    openp=sub.add_parser("compose",help="Open one opted-in draft, no send");openp.add_argument("id",type=int)
    sub.add_parser("poll",help="Read known-contact replies via configured IMAP inboxes")
    route=sub.add_parser("route",help="Assign explicit authorized sender; no rotating accounts")
    route.add_argument("id",type=int);route.add_argument("channel",choices=["email","whatsapp"]);route.add_argument("profile")
    sub.add_parser("metrics");sub.add_parser("list");sub.add_parser("queue");sub.add_parser("export")
    dash=sub.add_parser("dashboard");dash.add_argument("--open",action="store_true")
    sub.add_parser("doctor",help="Check configuration without network or secret output")
    return p.parse_args()

def main():
    a=parse();c=Config()
    # Never mix demo data into production database.
    db=DB(c.path("DATABASE","data/saathi.sqlite3") if a.cmd!="demo" else ROOT/"data/demo.sqlite3")
    try:
        if a.cmd=="doctor":
            print("Python:",sys.version.split()[0]); print("Database:",c.path("DATABASE","data/saathi.sqlite3"))
            for key in ("LLM_PROVIDER","DISCOVERY_PROVIDER","LIVE_SEND","CAMPAIGN_APPROVED","AUTO_SEND","MULTI_SENDER"):
                print(key+":"+c.get(key,"rules" if key=="LLM_PROVIDER" else "csv" if key=="DISCOVERY_PROVIDER" else "false"))
            for key in ("GEMINI_API_KEY","COMPATIBLE_API_KEY","SMTP_PASSWORD","IMAP_PASSWORD","WA_ACCESS_TOKEN"):
                print(f"{key}: {'configured' if c.get(key) else 'not configured'}")
            return
        if a.cmd=="demo":
            for row in read_csv(ROOT/"data/demo_leads.csv"):db.add(row,demo=True)
            print("SIMULATED ONLY:",cycle(db,Config({"LLM_PROVIDER":"rules","AUTO_SEND":"false","IMAP_HOST":"","ALLOW_CLOUD_AI":"false"}),discover=False,demo=True))
            print("Dashboard:",report(db,c,ROOT/"data/demo_report.html"))
            return
        if a.cmd=="run":
            # Live flag and three switches are required; no accidental sending.
            if a.live and not (c.yes("LIVE_SEND") and c.yes("AUTO_SEND") and c.yes("CAMPAIGN_APPROVED")):
                raise ValueError("Set LIVE_SEND, AUTO_SEND and CAMPAIGN_APPROVED only after reviewing configured campaign")
            interval=c.num("INTERVAL_SECONDS",900,300,86400)
            while True:
                print(json.dumps(cycle(db,c,live=a.live),ensure_ascii=False),flush=True)
                report(db,c,ROOT/"data/report.html");export(db,ROOT/"data/export.csv")
                print(json.dumps(metrics(db,c)),flush=True)
                if a.once:break
                time.sleep(interval)
        elif a.cmd=="import":
            path=Path(a.path)
            if not path.is_file(): raise ValueError("CSV file not found")
            count=consented=0
            for row in read_csv(path):
                id,new=db.add(row);count+=int(new)
                if id and a.with_consent:
                    for channel,key in (("email","consent_email_proof"),("whatsapp","consent_wa_proof")):
                        proof=(row.get(key) or "").strip()
                        if proof:
                            try:db.consent(id,channel,proof);consented+=1
                            except ValueError as e:print(f"Consent skipped for lead {id}: {e}")
            print(f"Imported {count} new records; {consented} consent records. Consent is never inferred from contact availability.")
        elif a.cmd=="consent":
            db.consent(a.id,a.channel,a.proof)
            print("Consent evidence recorded. It is your responsibility to verify its accuracy and scope.")
        elif a.cmd=="approve":
            m=db.one("SELECT * FROM messages WHERE id=?",(a.id,))
            if not m or m["status"] not in ("draft","approved"):raise ValueError("No active draft")
            l=db.one("SELECT * FROM leads WHERE id=?",(m["lead_id"],))
            if m["channel"] not in ("email","whatsapp"):raise ValueError("No contact channel")
            okay,reason=eligible(db,l,m["channel"])
            if not okay:raise ValueError(reason)
            if m["channel"]=="whatsapp" and m["mode"]!="template":raise ValueError("Use approved WhatsApp template, not arbitrary AI text")
            with db.tx() as conn:conn.execute("UPDATE messages SET approved=1,status='approved' WHERE id=?",(a.id,))
            db.audit("approved","Operator approved draft",l["id"]); print("Approved (not sent)")
        elif a.cmd=="send":print("Provider-accepted sends:",dispatch(db,c,a.live))
        elif a.cmd=="reply":
            ref=a.ref or hashlib.sha256((str(a.id)+a.channel+a.body).encode()).hexdigest()
            print("Recorded:",record(db,c,a.id,a.channel,a.body,"manual:"+ref))
        elif a.cmd=="poll":
            n=sum(poll_imap(db,profile,id) for id,profile in Router(c).email_inboxes());print("New replies:",n)
        elif a.cmd=="route":Router(c).assign(db,a.id,a.channel,a.profile);print("Sender route assigned")
        elif a.cmd=="stop":db.stop(a.id);print("Suppressed")
        elif a.cmd in ("status","bant"):
            l=db.one("SELECT * FROM leads WHERE id=?",(a.id,))
            if not l or l["demo"] or l["suppression"]:raise ValueError("No eligible real lead")
            if len(a.proof.strip())<12:raise ValueError("Record meaningful evidence")
            with db.tx() as conn:
                if a.cmd=="status":
                    conn.execute("UPDATE leads SET stage=?,updated_at=? WHERE id=?",(a.stage,now(),a.id))
                else:
                    conn.execute(f"UPDATE leads SET {a.dimension}=1,updated_at=? WHERE id=?",(now(),a.id))
            db.audit(a.cmd,a.proof,a.id);print("Recorded")
        elif a.cmd=="compose":open_draft(db,a.id);print("Opened compose window only")
        elif a.cmd=="metrics":print(json.dumps(metrics(db,c),indent=2))
        elif a.cmd=="list":
            for x in db.rows("SELECT id,company,city,score,stage,reason FROM leads ORDER BY score DESC,id"):print(json.dumps(x,ensure_ascii=False))
        elif a.cmd=="queue":
            for x in db.rows("SELECT id,lead_id,channel,kind,status,body FROM messages ORDER BY id DESC LIMIT 100"):print(json.dumps(x,ensure_ascii=False))
        elif a.cmd=="export":print(export(db,ROOT/"data/export.csv"))
        elif a.cmd=="dashboard":
            path=report(db,c,ROOT/"data/report.html");print(path)
            if a.open:webbrowser.open(path.as_uri())
    finally:db.close()
if __name__=="__main__":
    try:main()
    except KeyboardInterrupt: print("\nStopped safely.")
    except Exception as e:
        print(type(e).__name__+": "+str(e),file=sys.stderr);sys.exit(1)
