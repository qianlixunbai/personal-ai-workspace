#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$JavaHome, [string]$DistributionName = '', [string]$PostgresArchive = '')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
Set-Location -LiteralPath $repo
$JavaHome = [IO.Path]::GetFullPath($JavaHome).TrimEnd('\')
if (!$IsWindows -or !(Test-Path -LiteralPath (Join-Path $JavaHome 'bin/java.exe'))) { throw 'Explicit local JDK 21 required.' }
$release = Get-Content -LiteralPath (Join-Path $JavaHome 'release') -Raw
if ($release -notmatch '(?m)^JAVA_VERSION="21(?:\.|\")') { throw 'JDK 21 required.' }
. (Join-Path $repo 'scripts/distribution/development-bundle.ps1')
Assert-DevelopmentBootstrap (Join-Path $repo 'bootstrap/PersonalAiWorkspace.NativeBootstrap/bin/Release/net10.0-windows')
$stage = $null
if ($DistributionName) {
    if ($DistributionName -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$' -or $DistributionName.Contains('..')) { throw 'Simple DistributionName required.' }
    $artifacts = Join-Path $repo 'artifacts'
    $destination = Join-Path $artifacts $DistributionName
    if ((Test-Path -LiteralPath $destination) -or (Test-Path -LiteralPath ($destination + '.zip'))) { throw 'Distribution already exists; choose a new name. Nothing is overwritten.' }
    for ($part = $artifacts; $part; $part = [IO.Path]::GetDirectoryName($part)) {
        if ((Test-Path -LiteralPath $part) -and ((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Linked output rejected.' }
    }
    $stage = Join-Path $artifacts ('.development-package-' + [Guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($stage) | Out-Null
}
$postgresHome = $null
if ($PostgresArchive) {
    $base = if ($stage) { $stage } else { Join-Path $repo ('.verification/pg-' + [Guid]::NewGuid().ToString('N')) }
    $postgresHome = Join-Path $base 'runtime/postgres/17.12'
    $postgresPins = Expand-DevelopmentPostgres ([IO.Path]::GetFullPath($PostgresArchive)) $postgresHome
}
# Explicit local-source/toolchain trust at build time. No runtime-supplied expected hashes.
$previousJavaHome = $env:JAVA_HOME
try {
    $env:JAVA_HOME = $JavaHome
    & (Join-Path $repo 'mvnw.cmd') -B -ntp -pl workspace-application -am '-Dmaven.test.skip=true' package
    if ($LASTEXITCODE -ne 0) { throw 'Runtime package failed.' }
} finally { $env:JAVA_HOME = $previousJavaHome }
$jar = Join-Path $repo 'target/personal-ai-workspace-0.1.0.jar'
& (Join-Path $repo 'scripts/package-windows.ps1') -AuditRuntimeJar $jar -ExpectedRuntimeKind default
$jnaJar = Join-Path $env:USERPROFILE '.m2/repository/net/java/dev/jna/jna/5.17.0/jna-5.17.0.jar'
Push-Location (Join-Path $repo 'desktop/frontend')
try { & npm.cmd run build; if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' } } finally { Pop-Location }
$manifest = Join-Path $repo '.verification/trusted-development-runtime-sources.local.json'
$format = 2
$sourceJava = $JavaHome; $sourceJar = $jar; $sourceJna = $jnaJar
if ($stage) {
    # Explicitly reviewed local JDK only; no binary download, jlink mutation or installer execution.
    # Include upstream legal notices and sources in the local prototype.
    foreach ($inputPath in @($JavaHome, $jnaJar)) {
        for ($part = $inputPath; $part; $part = [IO.Path]::GetDirectoryName($part)) {
            if ((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked distribution input rejected.' }
        }
    }
    foreach ($item in Get-ChildItem -LiteralPath $JavaHome -Recurse -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked JDK source rejected.' }
    }
    $runtime = Join-Path $stage 'runtime'
    $sourceJava = Join-Path $runtime 'java'
    [IO.Directory]::CreateDirectory($sourceJava) | Out-Null
    foreach ($name in @('bin', 'lib', 'conf', 'legal', 'jmods', 'include', 'release', 'LICENSE', 'README')) {
        Copy-Item -LiteralPath (Join-Path $JavaHome $name) -Destination $sourceJava -Recurse
    }
    $sourceJar = Join-Path $runtime 'personal-ai-workspace.jar'; $sourceJna = Join-Path $runtime 'jna-5.17.0.jar'
    Copy-Item -LiteralPath $jar -Destination $sourceJar
    Copy-Item -LiteralPath $jnaJar -Destination $sourceJna
    & (Join-Path $repo 'scripts/package-windows.ps1') -AuditRuntimeJar $sourceJar -ExpectedRuntimeKind default
    $manifest = Join-Path $repo ('.verification/' + $DistributionName + '-sources.local.json')
    $format = 3
}
$paths = @((Join-Path $sourceJava 'release'), $sourceJar, $sourceJna)
if ($stage) { $paths = @(Get-ChildItem -LiteralPath (Join-Path $stage 'runtime') -File -Recurse | Select-Object -ExpandProperty FullName) }
else {
    if ($postgresHome) { $paths += $postgresPins.Keys }
    foreach ($folder in @('bin', 'lib', 'conf')) {
        $paths += @(Get-ChildItem -LiteralPath (Join-Path $JavaHome $folder) -File -Recurse | Where-Object Name -ne 'src.zip' | Select-Object -ExpandProperty FullName)
    }
}
$files = @(foreach ($path in ($paths | Sort-Object -Unique)) {
    $absolute = [IO.Path]::GetFullPath($path)
    for ($part = $absolute; $null -ne $part; $part = [IO.Path]::GetDirectoryName($part)) {
        if ((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked development source rejected.' }
    }
    $name = if ($stage) { $absolute.Substring($stage.Length + 1).Replace('\', '/') } else { $absolute }
    $hash = (Get-FileHash -LiteralPath $absolute).Hash
    if ($postgresHome -and $absolute.StartsWith($postgresHome + '\', [StringComparison]::OrdinalIgnoreCase) -and
        $postgresPins[$absolute] -ne $hash) { throw 'PostgreSQL file differs from reviewed archive.' }
    [ordered]@{ Path=$name; Sha256=$hash.ToLowerInvariant() }
})
[IO.Directory]::CreateDirectory((Split-Path -Parent $manifest)) | Out-Null
if ($stage) { $sourceJava = 'runtime/java'; $sourceJar = 'runtime/personal-ai-workspace.jar'; $sourceJna = 'runtime/jna-5.17.0.jar' }
$sources = [ordered]@{Format=$format; JavaHome=$sourceJava; RuntimeJar=$sourceJar; JnaJar=$sourceJna; Files=$files}
if ($postgresHome) {
    if (@($files | Where-Object { $_.Path -like 'runtime/postgres/*' -or $postgresPins.ContainsKey($_.Path) }).Count -ne $postgresPins.Count) { throw 'Incomplete PostgreSQL payload.' }
    $sources.PostgresHome = if ($stage) { 'runtime/postgres/17.12' } else { $postgresHome }
}
$sources | ConvertTo-Json -Depth 5 -Compress | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM
if ((Get-Item -LiteralPath $manifest).Length -gt 262144) { throw 'Source manifest exceeds Desktop bound.' }
if ($stage) {
    # Keep the reviewed Development-only helper bytes and its external .NET 10 prerequisite.
    & dotnet publish (Join-Path $repo 'desktop/src/PersonalAiWorkspace.Desktop/PersonalAiWorkspace.Desktop.csproj') -c Debug -r win-x64 --self-contained true `
        '-p:Mmf3ProfileAcceptanceBuild=true' '-p:Mmf3AcceptanceBuild=false' '-p:FrontendSkipBuild=true' "-p:TrustedDevelopmentManifest=$manifest" `
        '-p:RuntimeFrameworkVersion=10.0.14' `
        '-p:PublishSingleFile=false' '-p:PublishTrimmed=false' '-p:DebugType=None' '-p:DebugSymbols=false' -o $stage -v minimal
    if ($LASTEXITCODE -ne 0) { throw 'Development Desktop publish failed.' }
    $assets = Get-Content -LiteralPath (Join-Path $repo 'desktop/src/PersonalAiWorkspace.Desktop/obj/project.assets.json') -Raw | ConvertFrom-Json
    Copy-DevelopmentNotices $stage $assets.project.restore.packagesPath (Join-Path $repo 'desktop/frontend')
    Copy-Item -LiteralPath (Join-Path $repo 'scripts/distribution/README-development.txt') -Destination (Join-Path $stage 'README.txt')
    $payload = @(Get-ChildItem -LiteralPath $stage -File -Recurse -Force | Sort-Object FullName | ForEach-Object {
        [ordered]@{path=$_.FullName.Substring($stage.Length + 1).Replace('\', '/'); sha256=(Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant(); bytes=$_.Length}
    })
    $bundle = [ordered]@{format='WORKSPACE_DEVELOPMENT_BUNDLE_V1'; trust='DEVELOPMENT_ONLY'; productionGo=$false; installer=$false; updatesEnabled=$false;
        rid='win-x64'; commit=(& git rev-parse HEAD).Trim(); sourceDirty=[bool]((& git status --porcelain) | Out-String).Trim();
        requiredNativeHelperRuntime='Microsoft.NETCore.App 10.0.x x64'; requiredWebView2='Microsoft Edge WebView2 Evergreen Runtime'; files=$payload
    }
    if ($postgresHome) { $bundle.postgres = $postgresRelease }
    $bundle | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $stage 'development-bundle.json') -Encoding utf8NoBOM
    Assert-DevelopmentBundle $stage | Out-Null
    # Both resolved paths are task-owned children of artifacts; no existing directory is moved/deleted.
    if ([IO.Path]::GetDirectoryName($stage) -cne $artifacts -or [IO.Path]::GetDirectoryName($destination) -cne $artifacts) { throw 'Unsafe bundle destination.' }
    [IO.Directory]::Move($stage, $destination)
    [IO.Compression.ZipFile]::CreateFromDirectory($destination, $destination + '.zip', [IO.Compression.CompressionLevel]::Fastest, $false)
    [ordered]@{result='BUILT_DEVELOPMENT_BUNDLE'; directory=$destination; archive=$destination + '.zip'; archiveSha256=(Get-FileHash -LiteralPath ($destination + '.zip')).Hash.ToLowerInvariant(); productionGo=$false; installer=$false} | ConvertTo-Json
    return
}
# A prior Debug output can contain a newer, untrusted PreserveNewest helper. Isolate managed builds.
$outputArgs = if ($postgresHome) { @('-o', (Join-Path $base 'desktop')) } else { @() }
& dotnet build (Join-Path $repo 'desktop/src/PersonalAiWorkspace.Desktop/PersonalAiWorkspace.Desktop.csproj') @outputArgs --no-restore '-p:Mmf3ProfileAcceptanceBuild=true' '-p:Mmf3AcceptanceBuild=false' '-p:FrontendSkipBuild=true' "-p:TrustedDevelopmentManifest=$manifest" -v minimal
if ($LASTEXITCODE -ne 0) { throw 'Profile Desktop build failed.' }
if ($postgresHome) {
    Assert-DevelopmentBootstrap (Join-Path $base 'desktop/NativeBootstrap')
    Write-Host "Development maintenance entry: $(Join-Path $base 'desktop/PersonalAiWorkspace.Desktop.exe')"
}
[ordered]@{result='BUILT_DEVELOPMENT_ONLY'; head=(& git rev-parse HEAD);manifestSha256=(Get-FileHash -LiteralPath $manifest).Hash.ToLowerInvariant();jarSha256=(Get-FileHash -LiteralPath $jar).Hash.ToLowerInvariant();sources=$files.Count;productionGo=$false} | ConvertTo-Json
