# Starts the standalone Qdrant vector database for Banking AI Test Lab (no Docker).
# Usage (from the project root):  powershell -ExecutionPolicy Bypass -File vector-db\start-qdrant.ps1
# Stop with Ctrl+C. Vector data is stored under %LOCALAPPDATA%\northstar-qdrant (see below).
$ErrorActionPreference = 'Stop'
$dir = Join-Path $PSScriptRoot 'qdrant'
$exe = Join-Path $dir 'qdrant.exe'
if (-not (Test-Path $exe)) {
  Write-Host 'qdrant.exe not found. Download qdrant-x86_64-pc-windows-msvc.zip from'
  Write-Host 'https://github.com/qdrant/qdrant/releases and unzip qdrant.exe into' $dir
  exit 1
}
# Data lives at a SHORT path: Qdrant's segment folders are deeply nested and fail with
# "The system cannot find the path specified" once the full path passes Windows' 260-character
# limit (LongPathsEnabled is off by default). Set QDRANT_STORAGE_DIR to put it elsewhere.
$storage = if ($env:QDRANT_STORAGE_DIR) { $env:QDRANT_STORAGE_DIR } else { Join-Path $env:LOCALAPPDATA 'northstar-qdrant' }
New-Item -ItemType Directory -Force (Join-Path $storage 'storage') | Out-Null
New-Item -ItemType Directory -Force (Join-Path $storage 'snapshots') | Out-Null
$env:QDRANT__STORAGE__STORAGE_PATH = Join-Path $storage 'storage'
$env:QDRANT__STORAGE__SNAPSHOTS_PATH = Join-Path $storage 'snapshots'
# Optional API key: if QDRANT_API_KEY is set in this shell, Qdrant will require it.
if ($env:QDRANT_API_KEY) { $env:QDRANT__SERVICE__API_KEY = $env:QDRANT_API_KEY }
Set-Location $dir
Write-Host 'Starting Qdrant on http://127.0.0.1:6333 (dashboard: http://127.0.0.1:6333/dashboard)'
Write-Host "Vector data: $storage"
& $exe --config-path (Join-Path $dir 'config\config.yaml')
