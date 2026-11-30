@echo off
rem ohpichamber-omp-launcher runtime=__RUNTIME_ID__ version=__RUNTIME_VERSION__ template=__TEMPLATE_GENERATION__
rem Written and owned by OhPiChamber. Do not edit: the app rewrites this file
rem when the bundled runtime changes, and removes it only while the marker
rem line above is present.
setlocal

rem Depth guard: copies of this launcher can sit at several PATH entries and
rem each one defers to the next. Without a cap they would run each other
rem forever, so the chain dies loudly instead of hanging the terminal.
set "DEPTH=%OHPICHAMBER_OMP_DEFER_DEPTH%"
if not defined DEPTH set "DEPTH=0"
set /a "DEPTH=DEPTH" 2>nul
if errorlevel 1 set "DEPTH=0"
if %DEPTH% GEQ 8 (
  endlocal
  echo omp launcher recursion limit reached: too many OhPiChamber omp launchers chained on PATH; remove the duplicates. 1>&2
  exit /b 1
)

set "SELF=%~f0"
set "REMAINING=%PATH%"

rem Defer scan first: another omp on PATH owns every verb, including update.
:pathloop
if not defined REMAINING goto bundled
for /f "delims=; tokens=1*" %%a in ("%REMAINING%") do (
  set "DIR=%%a"
  set "REMAINING=%%b"
)
if not defined DIR goto pathloop
set "CANDIDATE="
if exist "%DIR%\omp.exe" set "CANDIDATE=%DIR%\omp.exe"
if not defined CANDIDATE if exist "%DIR%\omp.cmd" set "CANDIDATE=%DIR%\omp.cmd"
if not defined CANDIDATE if exist "%DIR%\omp.bat" set "CANDIDATE=%DIR%\omp.bat"
if not defined CANDIDATE if exist "%DIR%\omp" set "CANDIDATE=%DIR%\omp"
if not defined CANDIDATE goto pathloop
for %%c in ("%CANDIDATE%") do set "CANDIDATE_FULL=%%~fc"
if /i "%CANDIDATE_FULL%"=="%SELF%" goto pathloop
set /a "NEXTDEPTH=DEPTH+1"
endlocal & set "OHPICHAMBER_OMP_DEFER_DEPTH=%NEXTDEPTH%" & "%CANDIDATE%" %*
exit /b %errorlevel%

:bundled
if /i "%~1"=="update" goto updatemsg
if /i "%~1"=="upgrade" goto updatemsg
rem The defer depth is bookkeeping between launcher copies, not input for the
rem agent runtime: a bundled OMP that spawns nested omp runs must start them
rem with a fresh budget, so it never crosses into the bundled runtime.
endlocal & set "OHPICHAMBER_OMP_DEFER_DEPTH=" & "__BUN_PATH__" "__CLI_ENTRY__" %*
exit /b %errorlevel%

:updatemsg
endlocal
echo __UPDATE_MESSAGE__ 1>&2
exit /b 1
