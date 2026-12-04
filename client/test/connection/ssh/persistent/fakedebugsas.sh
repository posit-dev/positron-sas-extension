#!/bin/sh
# A stand-in for SAS's line-mode DATA step debugger when SAS reads its
# commands from stdin, for the DATA step debugger tests. It copies the
# behaviour captured on SAS Viya 4.0: the log is on stdout, `DEBUG> ` is
# printed without a newline after each command, commands are not echoed,
# %put still runs while paused, and the debugger option stays on after quit
# until it is set to another value. It prompts, answers the extension's
# system variables code, and understands endsas.
n=0
src=off
dbg=off
state=normal
count=0
cur=0
say() { printf '%s\n' "$1"; }
prompt() { printf 'DEBUG> '; }
echo "NOTE: Fake SAS started."
printf '?'
show_stop() { # kind
  eval "text=\$body_$cur"
  say "$1 line $((cur + 2)) column 3"
  say "  $((cur + 2))   $text"
}
while IFS= read -r line; do
  # The extension's system variables code ends without a newline, so the
  # first line after it arrives indented.
  line=${line#"${line%%[![:space:]]*}"}
  case "$line" in
    *endsas*) say "NOTE: Fake SAS ended."; exit 0 ;;
    *"put 'WORKDIR'"*) printf 'WORKDIR%s WORKDIREND\n' "$PWD"; continue ;;
    *"put 'SASENC'"*) printf 'SASENC utf-8 SASENCEND\n'; continue ;;
  esac
  case "$state" in
    normal)
      case "$line" in
        "resetline;") n=0 ;;
        "options notes source;") src=on ;;
        "options dsoptions=ldebug"*) n=$((n + 1)); dbg=on
          [ "$src" = on ] && say "$n    $line" ;;
        "options dsoptions=nodebug;") dbg=off; say "NOTE: dsoptions=nodebug" ;;
        "data _null_;"*)
          if [ "$dbg" = on ]; then
            n=$((n + 1)); say "$n    $line"; state=collecting; count=0
          fi ;;
        "%put "*) v=${line#%put }; say "${v%;}" ;;
      esac ;;
    collecting)
      n=$((n + 1)); say "$n    $line"
      case "$line" in
        "run;")
          cur=1; state=paused
          say ""
          show_stop "Stopped at"
          prompt ;;
        *) count=$((count + 1)); eval "body_$count=\$line" ;;
      esac ;;
    paused|finished)
      case "$line" in
        "step;")
          if [ "$state" = paused ] && [ "$cur" -lt "$count" ]; then
            cur=$((cur + 1)); show_stop "Stepped to"
          else
            state=finished
            say "The DATA STEP program has completed execution"
            say "  $((count + 2)) run;"
          fi ;;
        "go;")
          state=finished
          say "The DATA STEP program has completed execution"
          say "  $((count + 2)) run;" ;;
        "break "*) v=${line#break }; say "Breakpoint 1 set at line ${v%;}" ;;
        "examine _all_;")
          say "a = $cur"
          say "_N_ = 1" ;;
        "describe _all_;")
          say "Name = a, Type = NUM, Length = 8"
          say "Name = _N_, Type = NUM, Length = 8" ;;
        "quit;") state=normal; continue ;;
        "%put "*) v=${line#%put }; say "${v%;}" ;;
      esac
      prompt ;;
  esac
done
exit 0
