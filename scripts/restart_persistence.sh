#!/usr/bin/env bash
# A07.F02/A09.F03: a delayed automation job and DB rows survive a restart of worker + redis + postgres.
set -u
cd "$(dirname "$0")/.."; set -a; . ./.env; set +a
A=localhost:4006/api/v1; S=$RANDOM
tok() { curl -s -X POST $A/auth/login -H 'content-type: application/json' -d "{\"org\":\"acme\",\"email\":\"$1@acme.example\",\"password\":\"$SEED_PASSWORD\"}" | sed 's/.*"accessToken":"\([^"]*\)".*/\1/'; }
AD=$(tok admin); RP=$(tok rep)
J() { curl -s -X "$1" "$A$2" -H "authorization: Bearer $3" -H 'content-type: application/json' ${4:+-d "$4"}; }
RULE=$(J POST /automation/rules $AD "{\"name\":\"persist $S\",\"trigger\":\"opportunity.created\",\"conditions\":[{\"field\":\"amount\",\"op\":\"eq\",\"value\":$((S+1000000))}],\"action\":{\"type\":\"create_task\",\"title\":\"Persisted $S\"},\"delayMs\":25000}" | sed 's/.*"id":"\([^"]*\)".*/\1/')
J POST /opportunities $RP "{\"title\":\"Persist $S\",\"amount\":$((S+1000000))}" >/dev/null
T0=$(date +%s)
docker compose restart worker redis postgres >/dev/null 2>&1
echo "restarted worker+redis+postgres at +$(( $(date +%s)-T0 ))s"
until curl -sf localhost:4006/ready >/dev/null; do sleep 2; done
echo "stack ready again at +$(( $(date +%s)-T0 ))s"
for i in $(seq 1 30); do
  N=$(J GET /tasks $RP | grep -c "Persisted $S"); [ "$N" -ge 1 ] && break; sleep 2
done
echo "task 'Persisted $S' count=$N at +$(( $(date +%s)-T0 ))s (expected exactly 1)"
J PATCH /automation/rules/$RULE $AD '{"enabled":false}' >/dev/null
