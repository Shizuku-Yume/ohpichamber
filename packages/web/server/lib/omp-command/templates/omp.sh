#!/bin/sh
# ohpichamber-omp-launcher runtime=__RUNTIME_ID__ version=__RUNTIME_VERSION__ template=__TEMPLATE_GENERATION__
# Written and owned by OhPiChamber. Do not edit: the app rewrites this file
# when the bundled runtime changes, and removes it only while the marker line
# above is present.
SELF="$0"
case "$SELF" in
  */*) ;;
  *)
    RESOLVED=$(command -v -- "$SELF" 2>/dev/null) || RESOLVED=$SELF
    SELF=$RESOLVED
    ;;
esac

canonicalize() {
  TARGET=$1
  DEPTH=0
  while [ -L "$TARGET" ] && [ "$DEPTH" -lt 16 ]; do
    LINK_TARGET=$(readlink "$TARGET" 2>/dev/null) || break
    case "$LINK_TARGET" in
      /*) TARGET=$LINK_TARGET ;;
      *) TARGET=$(cd "$(dirname "$TARGET")" 2>/dev/null && pwd -P)/$(basename "$LINK_TARGET") ;;
    esac
    DEPTH=$((DEPTH + 1))
  done
  printf '%s' "$TARGET"
}

SELF_REAL=$(canonicalize "$SELF")

# Depth guard: copies of this launcher can sit at several PATH entries, and
# each one defers to the next. Without a cap they would exec each other
# forever, so the chain dies loudly instead of hanging the terminal.
DEFER_DEPTH=${OHPICHAMBER_OMP_DEFER_DEPTH:-0}
case "$DEFER_DEPTH" in
  ''|*[!0-9]*) DEFER_DEPTH=0 ;;
esac
if [ "$DEFER_DEPTH" -ge 8 ]; then
  echo 'omp launcher recursion limit reached: too many OhPiChamber omp launchers chained on PATH; remove the duplicates.' >&2
  exit 1
fi

# Defer scan first: another omp on PATH owns every verb, including update.
IFS=:
set -f
for DIR in $PATH; do
  [ -n "$DIR" ] || continue
  CANDIDATE=$DIR/omp
  if [ -x "$CANDIDATE" ] && [ ! -d "$CANDIDATE" ]; then
    CANDIDATE_REAL=$(canonicalize "$CANDIDATE")
    if [ "$CANDIDATE_REAL" != "$SELF_REAL" ]; then
      OHPICHAMBER_OMP_DEFER_DEPTH=$((DEFER_DEPTH + 1))
      export OHPICHAMBER_OMP_DEFER_DEPTH
      set +f
      unset IFS
      exec "$CANDIDATE" "$@"
    fi
  fi
done
set +f
unset IFS

if [ "${1:-}" = "update" ] || [ "${1:-}" = "upgrade" ]; then
  echo '__UPDATE_MESSAGE__' >&2
  exit 1
fi

# The defer depth is bookkeeping between launcher copies, not input for the
# agent runtime: a bundled OMP that spawns nested omp runs must start them
# with a fresh budget, so it never crosses the exec.
unset OHPICHAMBER_OMP_DEFER_DEPTH

exec '__BUN_PATH__' '__CLI_ENTRY__' "$@"
