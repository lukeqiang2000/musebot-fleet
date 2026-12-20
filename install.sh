#!/usr/bin/env bash
# MuseBot Fleet one-command install (Linux/macOS)
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js not found. Install Node 18+ first: https://nodejs.org/"
  exit 1
fi
echo "Node $(node -v) OK"

cd mc-bot
if [ ! -d node_modules ]; then
  echo "Installing dependencies..."
  npm install --omit=dev
else
  echo "Dependencies already installed, skipping."
fi

# Config template (never overwrite)
if [ ! -f config.json ]; then
  cp ../config.example.json config.json
  echo "Created mc-bot/config.json - edit server host/port, bot count, AuthMe, owners."
else
  echo "mc-bot/config.json exists, kept."
fi

# Rules / memory / shared pool (never overwrite)
mkdir -p memory
if [ ! -f memory/SHARED.md ]; then
  cp ../examples/SHARED.example.md memory/SHARED.md
  echo "Created mc-bot/memory/SHARED.md"
fi
COUNT=$(node -e "try{console.log(require('./config.json').bots.count||10)}catch(e){console.log(10)}")
PREFIX=$(node -e "try{console.log(require('./config.json').bots.namePrefix||'MuseBot')}catch(e){console.log('MuseBot')}")
i=1
while [ "$i" -le "$COUNT" ]; do
  if [ "$i" -eq 1 ]; then NAME="$PREFIX"; else NAME="$PREFIX$i"; fi
  if [ ! -f "memory/$NAME.md" ]; then
    sed "s/<BotName>/$NAME/g" ../examples/bot-memory.example.md > "memory/$NAME.md"
    echo "Created memory/$NAME.md"
  fi
  i=$((i+1))
done

if [ ! -f ../mc-bot-password.txt ]; then
  echo "NOTE: create ../mc-bot-password.txt with the bot AuthMe password (never commit it)."
fi

echo ""
echo "Done. Start the fleet with:"
echo "  node mc-bot/fleet.js"
