#!/bin/sh
# A stand-in for SAS in batch mode, for the background job tests: reads
# -sysin, writes -log and -print, and exits as SAS would.
#   FAKE_SLEEP n;   sleeps n seconds first
#   FAKE_WARNING;   exit code 1, with a warning in the log
#   FAKE_ERROR;     exit code 2, with an error in the log
#   FAKE_HTML;      writes results.html to $POSITRON_SAS_JOB_DIR
while [ $# -gt 0 ]; do
  case "$1" in
    -sysin) sysin=$2; shift ;;
    -log) log=$2; shift ;;
    -print) print=$2; shift ;;
  esac
  shift
done
[ -f "$sysin" ] || exit 9
n=$(sed -n 's/.*FAKE_SLEEP \([0-9]*\);.*/\1/p' "$sysin" | head -1)
[ -n "$n" ] && sleep "$n"
rc=0
{
  echo "NOTE: Copyright (c) fake SAS."
  i=0
  while IFS= read -r line; do
    i=$((i + 1))
    echo "$i   $line"
  done < "$sysin"
  if grep -q FAKE_WARNING "$sysin"; then
    echo "WARNING: Apparent symbolic reference X not resolved."
    rc=1
  fi
  if grep -q FAKE_ERROR "$sysin"; then
    echo "ERROR: Something went wrong."
    echo "       It went on."
    rc=2
  fi
  echo "NOTE: The SAS System used:"
} > "$log"
echo "The SAS System listing" > "$print"
if grep -q FAKE_HTML "$sysin"; then
  echo "<html><body>results</body></html>" > "$POSITRON_SAS_JOB_DIR/results.html"
fi
exit $rc
