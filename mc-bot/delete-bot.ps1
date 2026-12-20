# Delete one MuseBot by name (user 2026-12-20 13:39).
# Usage: .\delete-bot.ps1 MuseBot99        (leader MuseBot needs -Yes)
param(
  [Parameter(Mandatory = $true)][string]$Name,
  [switch]$Yes
)
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pyArgs = @((Join-Path $dir 'delete-bot.py'), $Name)
if ($Yes) { $pyArgs += '--yes' }
python @pyArgs
exit $LASTEXITCODE
