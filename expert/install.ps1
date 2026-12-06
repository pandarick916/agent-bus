param(
  [string]$WorkBuddyHome = "$env:USERPROFILE\.workbuddy",
  [string]$RuntimeHome = "$env:USERPROFILE\.agent-bus",
  [string]$Project = ""
)
$ErrorActionPreference = "Stop"
$manifestPath = Join-Path $PSScriptRoot ".codebuddy-plugin\plugin.json"
$ver = ([System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json).version
$repo = Split-Path $PSScriptRoot -Parent

# Resolve runtime source: packaged layout first, then repo layout (dev install)
$rt = Join-Path $PSScriptRoot "tools\agent-bus"
if (-not (Test-Path $rt)) {
  if (Test-Path (Join-Path $repo "src")) { $rt = $repo } else { throw "runtime not found; run build.ps1 first" }
}

# 1) expert -> WorkBuddy expert cache
$dest = Join-Path $WorkBuddyHome "plugins\cache\my-experts\agent-bus-operator\$ver"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$exclude = @("dist", "build.ps1", "install.ps1", "verify-clean-room.ps1", "node_modules")
Get-ChildItem (Join-Path $PSScriptRoot "*") | Where-Object { $exclude -notcontains $_.Name } | ForEach-Object {
  Copy-Item $_.FullName (Join-Path $dest $_.Name) -Recurse -Force
}

# Dev installs have no tools/ in the source tree; mirror the packaged layout so both look identical.
$packTools = Join-Path $dest "tools\agent-bus"
if (-not (Test-Path $packTools)) {
  New-Item -ItemType Directory -Force -Path $packTools | Out-Null
  foreach ($part in @("src", "bin", "templates", "package.json")) {
    $s = Join-Path $rt $part
    if (Test-Path $s) { Copy-Item $s (Join-Path $packTools $part) -Recurse -Force }
  }
}
Write-Host "[ok] expert installed: $dest"

# 2) runtime -> stable home (skills reference this absolute path, no env var needed)
New-Item -ItemType Directory -Force -Path $RuntimeHome | Out-Null
foreach ($part in @("src", "bin", "templates", "package.json")) {
  $s = Join-Path $rt $part
  if (Test-Path $s) { Copy-Item $s (Join-Path $RuntimeHome $part) -Recurse -Force }
}
$cli = Join-Path $RuntimeHome "bin\bus.mjs"
$verOut = & node $cli version
if ($LASTEXITCODE -ne 0) { throw "runtime smoke test failed" }
Write-Host "[ok] runtime installed: $RuntimeHome"
Write-Host "     $verOut"

# 3) optional: initialize a workspace right away
if ($Project) {
  $p = (Resolve-Path $Project).Path
  & node $cli init --project $p
  if ($LASTEXITCODE -ne 0) { throw "init failed for $p" }
  Write-Host "[ok] project initialized: $p"
}

Write-Host ""
Write-Host "Next: open WorkBuddy -> Experts -> 'Cross-Agent Handoff Desk'"
Write-Host "CLI:  node `"$cli`" --help"
