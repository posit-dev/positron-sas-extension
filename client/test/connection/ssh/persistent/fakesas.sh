#!/bin/sh
# A stand-in for SAS in line mode, for the persistent session tests: it
# prompts, answers the extension's system variables code, and runs %put,
# %sleep and endsas. The log goes to stderr, as SAS's does.
echo "NOTE: Fake SAS started." >&2
printf '?'
while read -r line; do
  case "$line" in
    *endsas*) echo "NOTE: Fake SAS ended." >&2; exit 0 ;;
    *"put 'WORKDIR'"*) printf 'WORKDIR%s WORKDIREND\n' "$PWD" >&2 ;;
    *"put 'SASENC'"*) printf 'SASENC utf-8 SASENCEND\n' >&2 ;;
    "%sleep "*) v=${line#%sleep }; sleep "${v%;}" ;;
    "%put "*) v=${line#%put }; printf '%s\n' "${v%;}" >&2 ;;
  esac
done
exit 0
