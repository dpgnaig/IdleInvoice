$ErrorActionPreference = 'Stop'

$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$out = Join-Path $PSScriptRoot 'out'

Push-Location (Join-Path $root 'api')
try {
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'api build failed' }
} finally {
    Pop-Location
}

if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force -Path "$out/api", "$out/parser", "$out/systemd" | Out-Null

Copy-Item "$root/api/dist" "$out/api/dist" -Recurse
Copy-Item "$root/api/package.json", "$root/api/package-lock.json" "$out/api/"
# Excel invoice export template: the API reads it from its working dir (/opt/idleinvoice/api)
if (-not (Test-Path "$root/TempLaploHD_CA2.xlsx")) { throw 'Missing TempLaploHD_CA2.xlsx at repo root' }
Copy-Item "$root/TempLaploHD_CA2.xlsx" "$out/api/"

Copy-Item "$root/parser/app" "$out/parser/app" -Recurse
Get-ChildItem "$out/parser" -Recurse -Directory -Filter __pycache__ | Remove-Item -Recurse -Force
Copy-Item "$root/parser/requirements.txt" "$out/parser/"

Copy-Item "$PSScriptRoot/systemd/*.service" "$out/systemd/"
Copy-Item "$PSScriptRoot/Caddyfile.tmpl" "$out/"
Copy-Item "$PSScriptRoot/deploy.sh", "$PSScriptRoot/install.sh", "$PSScriptRoot/update.sh" "$out/"

# Shell scripts, systemd units and Caddyfile run on Ubuntu: force LF (a Windows checkout may be CRLF, which breaks bash and systemd)
Get-ChildItem $out -Recurse -File | Where-Object { $_.Extension -in '.sh', '.service', '.tmpl' } | ForEach-Object {
    $text = [IO.File]::ReadAllText($_.FullName) -replace "`r`n", "`n"
    [IO.File]::WriteAllText($_.FullName, $text, (New-Object Text.UTF8Encoding $false))
}

Write-Host "Package ready: $out"
Write-Host "First deploy:  bash deploy/out/deploy.sh user@SERVER_IP https://your-app.vercel.app [path/to/key.pem]"
Write-Host "Quick update:  bash deploy/out/update.sh user@SERVER_IP [path/to/key.pem]"
