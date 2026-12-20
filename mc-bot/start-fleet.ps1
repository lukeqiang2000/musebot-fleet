$dir = $PSScriptRoot
# Rules/memory files (2026-12-20): auto-create for every bot in
# fleet-config (new bots included) if missing; never overwrite.
try {
  $memDir = Join-Path $dir 'memory'
  if (-not (Test-Path $memDir)) { New-Item -ItemType Directory -Path $memDir -Force | Out-Null }
  $rules = Join-Path $dir 'BOT-RULES.md'
  if (-not (Test-Path $rules)) {
    [System.IO.File]::WriteAllText($rules, "# MuseBot rules (single rules file)`n`nAuto-created. Edit this file for new rules.`n", (New-Object System.Text.UTF8Encoding $false))
  }
  $shared = Join-Path $memDir 'SHARED.md'
  if (-not (Test-Path $shared)) {
    [System.IO.File]::WriteAllText($shared, "# MuseBot shared memory pool`n`nAuto-created.`n", (New-Object System.Text.UTF8Encoding $false))
  }
  $cfg = Get-Content (Join-Path $dir 'fleet-config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($b in $cfg.bots) {
    $f = Join-Path $memDir ($b.name + '.md')
    if (-not (Test-Path $f)) {
      $tpl = '# ' + $b.name + " personal memory`n`nAuto-created on first creation/start. Rules: ../BOT-RULES.md, shared: SHARED.md.`n`n- bed: unknown`n- gear: unknown`n- important items: none known`n- task history: none (new bot)`n- deaths: none recorded`n"
      [System.IO.File]::WriteAllText($f, $tpl, (New-Object System.Text.UTF8Encoding $false))
      Write-Output ('auto-created memory file: memory\' + $b.name + '.md')
    }
  }
} catch { Write-Output ('ensure memory files failed: ' + $_.Exception.Message) }
# Sharded fleet (2026-12-20 user order): 5 Node processes, 40 bots dealt
# 8/8/8/8/8 interleaved. Each shard: own restart loop + log, session 0, no window.
foreach ($shard in 0, 1, 2, 3, 4) {
  $existing = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -match 'fleet\.js' -and $_.CommandLine -match "FLEET_SHARD=$shard" }
  if ($existing) { Write-Output ("shard $shard already-running pid=" + $existing.ProcessId); continue }
  $logFile = Join-Path $dir "fleet-shard$shard.log"
  if ((Test-Path $logFile) -and (Get-Item $logFile).Length -gt 20MB) {
    Move-Item $logFile (Join-Path $dir "fleet-shard$shard.log.1") -Force
  }
  $cmd = 'cmd /c cd /d ' + $dir + ' && set FLEET_LOGIN_GAP_MS=4000 && set FLEET_SHARDS=5 && set FLEET_SHARD=' + $shard +
    ' && for /L %i in (1,0,2) do (node fleet.js FLEET_SHARD=' + $shard + ' >> fleet-shard' + $shard + '.log 2>&1 & timeout /t 15 /nobreak >nul)'
  $r = Invoke-WmiMethod -Class Win32_Process -Name Create -ArgumentList $cmd
  Write-Output ("shard $shard started pid=" + $r.ProcessId + ' rc=' + $r.ReturnValue)
}
