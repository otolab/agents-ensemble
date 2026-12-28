@echo off
setlocal

if not defined ENSEMBLE_PI_CLI_NODE (
  echo [acp] builtin Pi Node.js executable was not configured 1>&2
  exit /b 1
)
if not defined ENSEMBLE_PI_CLI_EXECUTABLE (
  echo [acp] builtin Pi CLI was not configured 1>&2
  exit /b 1
)
if not defined ENSEMBLE_PI_PERMISSION_EXTENSION (
  echo [acp] builtin Pi permission extension was not configured 1>&2
  exit /b 1
)
if not defined ENSEMBLE_PI_SANDBOX_EXTENSION (
  echo [acp] builtin Pi sandbox extension was not configured 1>&2
  exit /b 1
)
if not defined ENSEMBLE_PI_JUDGE_EXTENSION (
  echo [acp] builtin Pi judge extension was not configured 1>&2
  exit /b 1
)
if not defined ENSEMBLE_PI_CLI_HOME (
  echo [acp] builtin Pi CLI HOME was not configured 1>&2
  exit /b 1
)

set "piNode=%ENSEMBLE_PI_CLI_NODE%"
set "piCli=%ENSEMBLE_PI_CLI_EXECUTABLE%"
set "piPermissionExt=%ENSEMBLE_PI_PERMISSION_EXTENSION%"
set "piSandboxExt=%ENSEMBLE_PI_SANDBOX_EXTENSION%"
set "piJudgeExt=%ENSEMBLE_PI_JUDGE_EXTENSION%"
set "HOME=%ENSEMBLE_PI_CLI_HOME%"
set "USERPROFILE=%ENSEMBLE_PI_CLI_USERPROFILE%"
set "ENSEMBLE_PI_CLI_NODE="
set "ENSEMBLE_PI_CLI_EXECUTABLE="
set "ENSEMBLE_PI_PERMISSION_EXTENSION="
set "ENSEMBLE_PI_SANDBOX_EXTENSION="
set "ENSEMBLE_PI_JUDGE_EXTENSION="
set "ENSEMBLE_PI_CLI_HOME="
set "ENSEMBLE_PI_CLI_USERPROFILE="
set "PI_ACP_PI_COMMAND="

set "piTrust=--no-approve"
if "%ENSEMBLE_PI_PROJECT_TRUSTED%"=="1" set "piTrust=--approve"
set "ENSEMBLE_PI_PROJECT_TRUSTED="
"%piNode%" "%piCli%" -e "%piSandboxExt%" -e "%piJudgeExt%" -e "%piPermissionExt%" %piTrust% %*
exit /b %ERRORLEVEL%
