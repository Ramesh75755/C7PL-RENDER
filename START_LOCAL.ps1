$ErrorActionPreference = "Stop"
Set-Location "$PSScriptRoot\\functions"
if (!(Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  Write-Host "Created functions\\.env. Edit it and add your private Firebase service account path, JWT secret and owner login."
  notepad ".env"
  exit
}
npm install
npm start
