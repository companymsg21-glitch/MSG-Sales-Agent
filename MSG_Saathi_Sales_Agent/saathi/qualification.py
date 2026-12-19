"""Deterministic ICP/BANT inspired by PulseAgent; no fabricated evidence."""
from .db import clean

FIT={"salon","beauty","hairdresser","bakery","restaurant","clinic","dentist","doctors",
     "coaching","school","agency","digital agency","marketing agency","ecommerce","retail"}
SIGNALS={
    "website_unlisted":(18,"Website absent from source only; verify"),
    "website_listed":(7,"Website listed; opportunity not proven"),
    "website_issue_verified":(35,"Recorded website issue"),
    "hiring_developer_verified":(38,"Recorded developer hiring signal"),
    "requested_quote":(48,"Recorded service inquiry"),
    "requested_demo":(48,"Recorded demo request"),
}
def assess(lead):
    score=0; reasons=[]
    if lead["category"].lower() in FIT:
        score+=30; reasons.append("Target industry")
    if lead["city"]: score+=5
    if lead["source_url"]: score+=15; reasons.append("Source recorded")
    signal=lead["signal"].lower()
    if lead["evidence"]:
        gain,reason=SIGNALS.get(signal,(0,"No recognized signal"))
        score+=gain; reasons.append(reason)
    if lead["email"] or lead["phone"]: score+=8
    if lead["consent_email"] or lead["consent_wa"]: score+=8
    score=min(100,score)
    # Qualified prospect != interested buyer. Need must be explicitly recorded from a reply.
    return score, "; ".join(reasons), score>=60 and bool(lead["source_url"] and lead["evidence"])
def bant(lead):
    return sum(int(bool(lead[k])) for k in ("budget","authority","need","timeline"))
