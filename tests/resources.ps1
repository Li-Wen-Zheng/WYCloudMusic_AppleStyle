#requires -Version 7.2
param(
    [int]$Seconds = 12,
    [string]$Output,
    [string]$PlayerRoot
)
$ErrorActionPreference = 'Stop'
if ($Seconds -lt 3) { throw 'Sample at least three seconds per scene' }
$cpuCount = [Environment]::ProcessorCount
$processCategory = [Diagnostics.PerformanceCounterCategory]::new('Process')
$engineCategory = [Diagnostics.PerformanceCounterCategory]::new('GPU Engine')
$memoryCategory = [Diagnostics.PerformanceCounterCategory]::new('GPU Process Memory')

function Read-PlayerCounters([int]$rootId) {
    $processes = $processCategory.ReadCategory()
    $ids = $processes['ID Process']
    $tree = @{ $rootId = 'host' }
    $names = @($ids.Keys | Where-Object { $_ -like 'msedgewebview2*' -or $_ -like 'AppleNeteaseMusicTauri*' })
    do {
        $count = $tree.Count
        foreach ($name in $names) {
            $parent = [int]$processes['Creating Process ID'][$name].RawValue
            $id = [int]$ids[$name].RawValue
            if ($tree.ContainsKey($parent) -or $id -eq $rootId) { $tree[$id] = $name }
        }
    } until ($tree.Count -eq $count)
    if ($tree[$rootId] -eq 'host') { throw "Player process $rootId exited" }
    $cpu = @{}
    $ws = $privateWs = $privateBytes = 0L
    foreach ($id in $tree.Keys) {
        $name = $tree[$id]
        $cpu[$id] = $processes['% Processor Time'][$name].RawValue
        $ws += $processes['Working Set'][$name].RawValue
        $privateWs += $processes['Working Set - Private'][$name].RawValue
        $privateBytes += $processes['Private Bytes'][$name].RawValue
    }
    $cpuTime = [Diagnostics.Stopwatch]::GetTimestamp()
    $engines = @{}
    $counters = $engineCategory.ReadCategory()['Running Time']
    $gpuTime = [Diagnostics.Stopwatch]::GetTimestamp()
    foreach ($entry in $counters.Values) {
        if ($entry.InstanceName -match '^pid_(\d+)_' -and $tree.ContainsKey([int]$Matches[1])) {
            $engines[$entry.InstanceName] = $entry.RawValue
        }
    }
    $gpuMem = $memoryCategory.ReadCategory()
    $dedicated = $shared = 0L
    foreach ($name in $gpuMem['Dedicated Usage'].Keys) {
        if ($name -match '^pid_(\d+)_' -and $tree.ContainsKey([int]$Matches[1])) {
            $dedicated += $gpuMem['Dedicated Usage'][$name].RawValue
            $shared += $gpuMem['Shared Usage'][$name].RawValue
        }
    }
    return @{cpu=$cpu; cpuTime=$cpuTime; gpuTime=$gpuTime; gpu=$engines; ws=$ws; privateWs=$privateWs;
        privateBytes=$privateBytes; dedicated=$dedicated; shared=$shared}
}

function Measure-Player([int]$rootId, [string]$scene) {
    $freq = [Diagnostics.Stopwatch]::Frequency
    $last = Read-PlayerCounters $rootId
    $rows = for ($i = 1; $i -le $Seconds; $i++) {
        Start-Sleep -Milliseconds 1000
        $now = Read-PlayerCounters $rootId
        $elapsed = ($now.cpuTime - $last.cpuTime) / $freq
        $gpuElapsed = ($now.gpuTime - $last.gpuTime) / $freq
        $busy = 0L
        foreach ($id in $now.cpu.Keys) {
            if ($last.cpu.ContainsKey($id)) { $busy += $now.cpu[$id] - $last.cpu[$id] }
        }
        # Windows engine running time and process CPU time are in 100 ns units.
        $engines = @{}
        foreach ($key in $now.gpu.Keys) {
            if (!$last.gpu.ContainsKey($key)) { continue }
            $engine = $key -replace '^pid_\d+_', ''
            $engines[$engine] += ($now.gpu[$key] - $last.gpu[$key]) / (1e5 * $gpuElapsed)
        }
        if (!$engines.Count) { throw 'GPU counters unavailable for this process tree' }
        $busiest = $engines.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1
        [pscustomobject]@{
            scene=$scene; sample=$i; seconds=[math]::Round($elapsed,4); processes=$now.cpu.Count
            cores=$cpuCount; cpuPct=[math]::Round($busy / (1e5 * $elapsed * $cpuCount),4)
            gpuPct=[math]::Round($busiest.Value,4); engine=$busiest.Key; gpuCounters=$engines.Count
            privateMiB=[math]::Round($now.privateWs/1MB,2); wsMiB=[math]::Round($now.ws/1MB,2)
            committedMiB=[math]::Round($now.privateBytes/1MB,2)
            dedicatedMiB=[math]::Round($now.dedicated/1MB,2); sharedMiB=[math]::Round($now.shared/1MB,2)
        }
        $last = $now
    }
    $summary = [ordered]@{scene=$scene; samples=$rows.Count; processes=$rows[-1].processes; cores=$cpuCount}
    foreach ($key in 'cpuPct','gpuPct','privateMiB','wsMiB','committedMiB','dedicatedMiB','sharedMiB') {
        $summary[$key] = [math]::Round(($rows | Measure-Object -Property $key -Average).Average,3)
    }
    Write-Host ($summary | ConvertTo-Json -Compress)
    if ($Output) { $rows | Export-Csv -NoTypeInformation -LiteralPath $Output -Append }
}

if ($Output -and (Test-Path -LiteralPath $Output)) { throw "Output already exists: $Output" }
$live = Get-Process -Name AppleNeteaseMusicTauri -ErrorAction SilentlyContinue
if (!$PlayerRoot) {
    if (!$live) { throw 'No running player' }
    Measure-Player $live.Id 'live'
    return
}
