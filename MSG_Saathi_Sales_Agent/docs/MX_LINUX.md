# MX Linux / Debian usage

No Docker, Node, Rust or local LLM required. These scripts run from a normal Bash terminal. Python 3.9+ is required. If python3 is missing, use your distro's package manager:

```bash
sudo apt update
sudo apt install python3
```

Do not run apt as part of the automatic sales-agent startup. The program needs no elevated privileges. Extract into your home directory, such as ~/MSG_Saathi_Sales_Agent.

```bash
cd ~/MSG_Saathi_Sales_Agent
bash start_demo.sh
bash setup_linux.sh
nano .env
bash run_once.sh
bash start_agent.sh
```

The non-live start is always a safe preview: no outbound delivery. A live launch explicitly requires approved configuration, verified opt-in, an authorized sender, and campaign approval. The project keeps daily sends conservative, has no 1,000/hour sending mode, and does not automate unsolicited calls or WhatsApp browser clicks.

For running in the background after configuration and a dry run:

```bash
nohup bash start_agent.sh > agent.log 2>&1 &
```

Record its PID from the shell, use Ctrl+C for a foreground run, or send TERM to your own recorded PID if backgrounded. Keep the laptop powered and prevent sleep if you want continuous operation. No systemd dependency.

## Throughput target

- 1,000 candidate records per hour is the local intake/scoring goal, **not** a delivery or client goal.
- Candidate = a new distinct business from an authorized data source. A source can contain duplicates/insufficient data; sources must be replenished and actual throughput will differ.
- CSV is streamed; MAX_BATCH=1000 limits each cycle; OSM source remains bounded by instance limits.
- Rule scoring runs locally. LLM_CALL_LIMIT controls cloud research calls per cycle rather than calling an LLM for every lead.
- Dashboard counts real candidate additions, qualification events, accepted sends, actual meetings and paid deals separately.
- Synthetic throughput benchmark tests local processing only, not internet discovery, LLM speed, real recipients or Windows/MX Linux laptop performance.

```bash
python3 benchmark.py --count 1000
python3 -m unittest discover -s tests -v
```

The actual MX Linux hardware has not been accessed or benchmarked. Measure locally with the included benchmark script.
