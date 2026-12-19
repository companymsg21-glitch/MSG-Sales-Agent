"""Reply ingestion: deterministic classification; never trust an email as a command."""
import imaplib, ssl, email, re, hashlib
from email.policy import default
from email.utils import parseaddr
from .db import now
from .messaging import eligible

STOP=re.compile(r"\b(stop|unsubscribe|remove me|not interested|do not contact|don't contact|no thanks|no more|mat bhej|nahi chahiye)\b|बंद करो|नहीं चाहिए|मैसेज मत",re.I)
QUOTE=re.compile(r"\b(price|cost|quote|pricing|budget|discount|payment|kitna|kitne)\b|कीमत|कितना",re.I)
INTEREST=re.compile(r"\b(interested|yes|demo|meeting|call me|details|send info|interested in|sure|let's talk)\b|हाँ|हां|जानकारी|डेमो",re.I)
LATER=re.compile(r"\b(later|next month|not now|busy|next week)\b|बाद में",re.I)

def classify(body):
    if STOP.search(body): return "opt_out"
    if QUOTE.search(body): return "quote_review"
    if LATER.search(body): return "later"
    if INTEREST.search(body): return "interested"
    return "review"

def record(db,c,id,channel,body,external_id):
    lead=db.one("SELECT * FROM leads WHERE id=?",(id,))
    if not lead: raise ValueError("Unknown lead")
    body=body.strip()[:6000]
    if not body: return False
    if db.one("SELECT id FROM replies WHERE external_id=?",(external_id,)): return False
    intent=classify(body)
    with db.tx() as conn:
        conn.execute("INSERT INTO replies(lead_id,channel,external_id,body,intent,created_at) VALUES(?,?,?,?,?,?)",
                     (id,channel,external_id,body,intent,now()))
        conn.execute("UPDATE messages SET status='cancelled' WHERE lead_id=? AND status IN ('draft','approved')",(id,))
        if not lead["suppression"] and lead["stage"] not in ("closed_won","closed_lost","meeting_booked"):
            stage={"opt_out":"opted_out","quote_review":"needs_review","later":"later","interested":"interested","review":"needs_review"}[intent]
            conn.execute("UPDATE leads SET stage=?,updated_at=?,need=CASE WHEN ?='interested' THEN 1 ELSE need END WHERE id=?",
                         (stage,now(),intent,id))
    if intent=="opt_out":
        db.stop(id,"Recipient opted out")
    elif intent=="interested" and channel=="email":
        allowed,_=eligible(db,lead,"email")
        message=f"Thanks for your interest in {c.get('BRAND','MSG Saathi')}. Could you tell us which service you need and your preferred timeline?"
        if c.get("BOOKING_URL").startswith("https://"):
            message+="\nYou can choose a meeting time here: "+c.get("BOOKING_URL")
        message+="\n\nIf you prefer not to hear from us, reply STOP."
        # A reply is a draft. Quotes, pricing, dates, and meeting confirmation are never fabricated.
        approved = int(allowed and c.yes("CAMPAIGN_APPROVED") and c.yes("AUTO_REPLY_INTERESTED"))
        with db.tx() as conn:
            conn.execute("INSERT OR IGNORE INTO messages(lead_id,channel,kind,subject,body,status,approved,mode,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (id,"email","response","Re: Your interest in MSG Saathi",message,"approved" if approved else "draft",approved,"template",now()))
    db.audit("reply_classified",intent,id)
    return True

def poll_imap(db,c,profile_id='primary'):
    c.require("IMAP_HOST","IMAP_USER","IMAP_PASSWORD")
    count=0
    with imaplib.IMAP4_SSL(c.get("IMAP_HOST"),ssl_context=ssl.create_default_context(),timeout=20) as imap:
        imap.login(c.get("IMAP_USER"),c.get("IMAP_PASSWORD"))
        status,_=imap.select("INBOX",readonly=True)
        if status!="OK": raise RuntimeError("Cannot read INBOX")
        status,data=imap.uid("search",None,"ALL")
        if status!="OK": raise RuntimeError("Cannot search inbox")
        # bounded; recent 100 messages, safe read-only BODY.PEEK
        for uid in data[0].split()[-100:]:
            status,items=imap.uid("fetch",uid,"(BODY.PEEK[HEADER.FIELDS (FROM MESSAGE-ID AUTO-SUBMITTED SUBJECT)] RFC822.SIZE)")
            if status!="OK":continue
            raw=next((x[1] for x in items if isinstance(x,tuple)),None)
            if not raw: continue
            message=email.message_from_bytes(raw,policy=default)
            sender=parseaddr(str(message.get("From","")))[1].lower()
            if not sender or message.get("Auto-Submitted","no").lower()!="no":continue
            # only known contacted leads; do not ingest unrelated mail
            matches=db.rows("SELECT * FROM leads l WHERE email=? AND EXISTS(SELECT 1 FROM messages m WHERE m.lead_id=l.id AND m.status='sent' AND m.sender_profile=?)",(sender,profile_id))
            if len(matches)!=1: continue
            ext="imap:"+profile_id+":"+str(message.get("Message-ID") or uid.decode())
            if db.one("SELECT id FROM replies WHERE external_id=?",(ext,)):continue
            status,parts=imap.uid("fetch",uid,"(BODY.PEEK[]<0.200000>)")
            raw=next((x[1] for x in parts if isinstance(x,tuple)),None)
            if not raw:continue
            parsed=email.message_from_bytes(raw,policy=default)
            part=parsed.get_body(preferencelist=("plain",))
            if not part:continue
            try: body=part.get_content()
            except Exception:continue
            # Remove quoted text to avoid classifying the assistant's own opt-out line.
            body=re.split(r"(?m)^On .+wrote:|^> |^-----Original Message-----",body,maxsplit=1)[0]
            count+=record(db,c,matches[0]["id"],"email",body,ext)
    return count
