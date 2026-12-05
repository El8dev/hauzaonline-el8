param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$GradleArgs
)

$java = $null
if ($env:JAVA_HOME -and (Test-Path "$env:JAVA_HOME\bin\java.exe")) {
    $java = "$env:JAVA_HOME\bin\java.exe"
} elseif (Test-Path "$env:LOCALAPPDATA\Android\Tools\jdk21\bin\java.exe") {
    $env:JAVA_HOME = "$env:LOCALAPPDATA\Android\Tools\jdk21"
    $java = "$env:JAVA_HOME\bin\java.exe"
} else {
    $java = (Get-Command java -ErrorAction Stop).Source
}

Push-Location $PSScriptRoot
try {
    & $java "-Dorg.gradle.appname=gradlew" -jar ".\gradle\wrapper\gradle-wrapper.jar" @GradleArgs
} finally {
    Pop-Location
}
exit $LASTEXITCODE
