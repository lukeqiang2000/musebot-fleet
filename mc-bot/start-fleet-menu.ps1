# MuseBot fleet launcher menu (2026-12-20 user order: choose bot count).
# Double-click start-fleet.bat -> menu: start N bots (1-10) / stop / status.
# Bots run hidden (WMI session 0, no window flash); only this menu is visible.
# Mechanism: fleet-config.json lists bots; shard processes poll it every 8s and
# add missing workers with RAM guard + staggered login. Already-running
# shards/bots are never duplicated. Reducing count while running does NOT
# kick bots (use Stop first, then Start with the smaller count).
param(
  [switch]$DryRun,
  [int]$Count = 0,
  [switch]$Observer,
  [switch]$StatusOnly
)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$dir = $PSScriptRoot
$master = @(
  @{ name = 'MuseBot';   role = 'leader-build' },
  @{ name = 'MuseBot2';  role = 'collect-wood-food' },
  @{ name = 'MuseBot3';  role = 'collect-stone' },
  @{ name = 'MuseBot4';  role = 'collect-iron-coal' },
  @{ name = 'MuseBot5';  role = 'collect-sand-redstone' },
  @{ name = 'MuseBot6';  role = 'collect-food' },
  @{ name = 'MuseBot7';  role = 'collect-wood' },
  @{ name = 'MuseBot8';  role = 'collect-stone' },
  @{ name = 'MuseBot9';  role = 'collect-wood' },
  @{ name = 'MuseBot10'; role = 'collect-food' }
)

function Get-FreeMB {
  $os = Get-CimInstance Win32_OperatingSystem
  return [int]($os.FreePhysicalMemory / 1024)
}
function Get-Procs($pattern) {
  return @(Get-CimInstance Win32_Process |
    Where-Object { $_.CommandLine -match $pattern })
}
function Get-OnlineBots {
  $f = Join-Path $dir 'fleet-status.json'
  if (-not (Test-Path $f)) { return @() }
  try {
    $st = Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json
    if (((Get-Date).ToUniversalTime() - [datetime]$st.ts).TotalSeconds -gt 60) { return @() }
    return @($st.bots | Where-Object { $_.online } | ForEach-Object { $_.name })
  } catch { return @() }
}
function Show-Status {
  $free = Get-FreeMB
  $shards = Get-Procs 'node fleet\.js'
  $obs = Get-Procs 'node observer\.js'
  $ntf = Get-Procs 'node notify\.js'
  $online = Get-OnlineBots
  Write-Host ''
  Write-Host ('可用内存: ' + $free + ' MB')
  Write-Host ('舰队分片进程: ' + $shards.Count + ' 个' +
    $(if ($shards.Count) { ' (PID ' + (($shards | ForEach-Object { $_.ProcessId }) -join ', ') + ')' } else { '' }))
  Write-Host ('通知进程: ' + $(if ($ntf.Count) { '运行中' } else { '未运行' }) +
    '   观察者 Muse: ' + $(if ($obs.Count) { '运行中' } else { '未运行' }))
  Write-Host ('在线机器人: ' + $online.Count + '/10' +
    $(if ($online.Count) { ' (' + ($online -join ', ') + ')' } else { '' }))
  Write-Host ''
}
function Start-Hidden($cmd, $label) {
  if ($DryRun) { Write-Host ('[干跑] 将隐藏启动 ' + $label + ': ' + $cmd); return }
  $r = Invoke-WmiMethod -Class Win32_Process -Name Create -ArgumentList $cmd
  Write-Host ($label + ' 已隐藏启动 pid=' + $r.ProcessId + ' rc=' + $r.ReturnValue)
}
function Ensure-BotMemory($names) {
  # Rules/memory files (2026-12-20): auto-create if missing, never overwrite.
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
  foreach ($name in $names) {
    $f = Join-Path $memDir ($name + '.md')
    if (-not (Test-Path $f)) {
      $tpl = '# ' + $name + " personal memory`n`nAuto-created on first creation/start. Rules: ../BOT-RULES.md, shared: SHARED.md.`n`n- bed: unknown`n- gear: unknown`n- important items: none known`n- task history: none (new bot)`n- deaths: none recorded`n"
      [System.IO.File]::WriteAllText($f, $tpl, (New-Object System.Text.UTF8Encoding $false))
      Write-Host ('auto-created memory file: memory\' + $name + '.md')
    }
  }
}
function Start-Fleet([int]$n, [bool]$withObserver) {
  if ($n -lt 1) { $n = 1 }
  if ($n -gt 10) { $n = 10 }
  $free = Get-FreeMB
  $online = Get-OnlineBots
  $shardsRunning = (Get-Procs 'node fleet\.js').Count
  # RAM guard: reserve 500MB for the box, ~70MB incremental per extra bot.
  $extra = [math]::Max(0, $n - $online.Count)
  $affordableExtra = [math]::Max(0, [math]::Floor(($free - 500) / 70))
  if ($extra -gt $affordableExtra) {
    $allowed = $online.Count + $affordableExtra
    Write-Host ('内存守卫: 可用 ' + $free + 'MB 不够再加 ' + $extra +
      ' 个机器人, 本次只启动到 ' + $allowed + ' 个 (其余等内存恢复后重跑本脚本)。')
    $n = [math]::Max($online.Count, $allowed)
    if ($n -eq 0) { Write-Host '内存太紧, 本次不启动机器人。'; return }
  }
  $want = $master[0..($n - 1)]
  if (-not $DryRun) { Ensure-BotMemory ($want | ForEach-Object { $_.name }) }
  Write-Host ('目标: ' + $n + ' 个机器人 (' + (($want | ForEach-Object { $_.name }) -join ', ') + ')')
  Write-Host ('当前在线: ' + $online.Count + ' 个, 分片进程: ' + $shardsRunning + ' 个, 可用内存: ' + $free + 'MB')
  if ($online.Count -ge $n -and $shardsRunning -gt 0) {
    Write-Host '已在运行的数量不少于目标, 不重复启动。(想减少数量: 先选停止, 再按小数量启动。)'
    if (-not (Get-Procs 'node notify\.js').Count) {
      $cmd = 'cmd /c cd /d ' + $dir +
        ' && for /L %i in (1,0,2) do (node notify.js >> notify.log 2>&1 & timeout /t 15 /nobreak >nul)'
      Start-Hidden $cmd '通知进程'
    }
  } else {
    # Write config with first N bots (backup first). Running shards poll the
    # config and add missing bots themselves; stopped shards get launched.
    $cfgPath = Join-Path $dir 'fleet-config.json'
    $cfgJson = @{ bots = $want } | ConvertTo-Json -Compress
    if ($DryRun) {
      Write-Host ('[干跑] 将写入 fleet-config.json: ' + $cfgJson)
    } else {
      if (Test-Path $cfgPath) {
        Copy-Item $cfgPath (Join-Path $dir 'fleet-config.json.bak-menu') -Force
      }
      [System.IO.File]::WriteAllText($cfgPath, $cfgJson, (New-Object System.Text.UTF8Encoding $false))
      Write-Host 'fleet-config.json 已更新 (旧版备份 fleet-config.json.bak-menu)。'
    }
    $shardCount = [math]::Min(3, $n)
    if ($shardsRunning -gt 0) { $shardCount = 3 }
    foreach ($shard in 0..($shardCount - 1)) {
      $existing = Get-Procs ('node fleet\.js FLEET_SHARD=' + $shard + '($|\s)')
      if ($existing.Count) {
        Write-Host ('分片 ' + $shard + ' 已在运行, 不重复启动 (会自动补齐新机器人)。')
        continue
      }
      $logFile = Join-Path $dir ('fleet-shard' + $shard + '.log')
      if (-not $DryRun -and (Test-Path $logFile) -and (Get-Item $logFile).Length -gt 20MB) {
        Move-Item $logFile (Join-Path $dir ('fleet-shard' + $shard + '.log.1')) -Force
      }
      $cmd = 'cmd /c cd /d ' + $dir + ' && set FLEET_LOGIN_GAP_MS=4000 && set FLEET_SHARDS=' + $shardCount +
        ' && set FLEET_SHARD=' + $shard +
        ' && for /L %i in (1,0,2) do (node fleet.js FLEET_SHARD=' + $shard +
        ' >> fleet-shard' + $shard + '.log 2>&1 & timeout /t 15 /nobreak >nul)'
      Start-Hidden $cmd ('分片 ' + $shard)
    }
    # Notify process (status aggregation / chat reporting) if not running.
    if (-not (Get-Procs 'node notify\.js').Count) {
      $cmd = 'cmd /c cd /d ' + $dir +
        ' && for /L %i in (1,0,2) do (node notify.js >> notify.log 2>&1 & timeout /t 15 /nobreak >nul)'
      Start-Hidden $cmd '通知进程'
    }
    Write-Host '机器人将错峰上线 (每个间隔约 4 秒, 内存守卫可能暂缓个别机器人)。'
  }
  if ($withObserver) {
    if ((Get-Procs 'node observer\.js').Count) {
      Write-Host '观察者 Muse 已在运行, 不重复启动。'
    } else {
      Start-Hidden ('cmd /c cd /d ' + $dir + ' && node observer.js >> observer.log 2>&1') '观察者 Muse'
    }
  }
}
function Stop-Fleet([bool]$withObserver) {
  # Kill node workers AND their cmd restart loops, else loops relaunch bots.
  $targets = @(Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -match 'node fleet\.js|node notify\.js' })
  if ($withObserver) {
    $targets += @(Get-CimInstance Win32_Process | Where-Object {
      $_.CommandLine -match 'node observer\.js' })
  }
  if (-not $targets.Count) { Write-Host '没有正在运行的舰队进程。'; return }
  foreach ($p in $targets) {
    Write-Host ('停止 PID ' + $p.ProcessId + ' ' + $p.Name)
    if (-not $DryRun) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  }
  Write-Host '已停止 (MC 服务器 Java 未动)。'
}

if ($StatusOnly) { Show-Status; exit }
if ($Count -gt 0) { Start-Fleet $Count ([bool]$Observer); exit }

while ($true) {
  Write-Host '=============================='
  Write-Host '  MuseBot 舰队启动器'
  Write-Host '  1. 启动机器人 (选数量 1-10)'
  Write-Host '  2. 停止机器人'
  Write-Host '  3. 查看状态'
  Write-Host '  4. 删除一个机器人 (按名字, 记忆归档可恢复)'
  Write-Host '  0. 退出'
  Write-Host '=============================='
  $choice = Read-Host '请选择'
  switch ($choice) {
    '1' {
      Show-Status
      $inputN = Read-Host '启动几个机器人? 输入 1-10 (回车=10)'
      $n = 10
      if ($inputN -match '^\d+$') { $n = [int]$inputN }
      $obsAns = Read-Host '观察者 Muse 一起启动吗? (Y/n)'
      Start-Fleet $n ($obsAns -notmatch '^[nN]')
    }
    '2' {
      $obsAns = Read-Host '观察者 Muse 也一起停吗? (y/N)'
      Stop-Fleet ($obsAns -match '^[yY]')
    }
    '3' { Show-Status }
    '4' {
      $delName = Read-Host '删除哪个机器人? 输入名字 (如 MuseBot99)'
      if ($delName) {
        $confirm = Read-Host ('确认删除 ' + $delName + '? 停该 bot、移出名单、记忆归档 (y/N)')
        if ($confirm -match '^[yY]') {
          $delArgs = @((Join-Path $dir 'delete-bot.py'), $delName)
          if ($delName -eq 'MuseBot') {
            $confirm2 = Read-Host '这是 MuseBot 本体, 再次确认删除? 输入 YES'
            if ($confirm2 -eq 'YES') { $delArgs += '--yes' } else { Write-Host '已取消。'; $delArgs = $null }
          }
          if ($delArgs) { python @delArgs }
        } else { Write-Host '已取消。' }
      }
    }
    '0' { break }
    default { Write-Host '输入不对, 请选 0-4。' }
  }
}
