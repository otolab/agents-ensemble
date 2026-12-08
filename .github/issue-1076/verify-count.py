#!/usr/bin/env python3
"""Check the final helper's ordered start/end events; never record argv."""
import collections
import json
from pathlib import Path
import sys

path = Path(sys.argv[1])
subject, base = sys.argv[2:4]
events = [json.loads(line) for line in path.read_text().splitlines()]
if len(events) % 2:
    raise SystemExit('unpaired spawn event')
counts = collections.Counter()
stderr_empty = collections.Counter()
statuses = collections.Counter()
for start, end in zip(events[::2], events[1::2]):
    if start.get('event') != 'start' or end.get('event') != 'end' or start.get('category') != end.get('category'):
        raise SystemExit('unexpected event order or category')
    if end.get('signal') is not None or end.get('hasError'):
        raise SystemExit('child spawn had a signal or error; count is not a successful observation')
    category = start['category']
    counts[category] += 1
    statuses[str(end.get('status'))] += 1
    if category == 'summary-invalid':
        if end.get('status') != 0:
            raise SystemExit('summary representative did not return status 0')
        stderr_empty[str(end.get('stderrEmpty'))] += 1
expected = 16 if subject == base else 4
if counts['summary-invalid'] != expected:
    raise SystemExit(f"summary count {counts['summary-invalid']} != expected {expected}")
print(f"starts={len(events)//2} ends={len(events)//2} summary_invalid={counts['summary-invalid']} other={counts['other']}")
print(f"status_counts={dict(statuses)} summary_stderr_empty_counts={dict(stderr_empty)}")
