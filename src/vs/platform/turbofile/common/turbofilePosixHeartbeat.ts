/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Returns a Bash 4.0-compatible helper that forwards command output while reporting a dot on
 * stderr every 30 seconds. The command status travels through a coprocess pipe, so both fast
 * success and fast failure wake immediately without a background sleep holding the SSH channel.
 */
export function buildPosixHeartbeatFunction(trackWrites?: 'copy' | 'move'): string {
	// Linux includes reaped children in the worker's wchar counter. Read that first,
	// then its one active cp/mv so a chunk transition cannot count a chunk twice.
	return [
		...(trackWrites ? [
			'tf_io() {',
			'  local key value',
			'  while read -r key value; do if [ "$key" = wchar: ]; then tf_bytes=$((tf_bytes+value)); return 0; fi; done 2>/dev/null < "/proc/$1/io"',
			'  return 1',
			'}',
			'tf_emit() {',
			'  if (($1>tf_last)); then',
			trackWrites === 'move'
				? '    printf "\\nTURBOFILE_MOVE_DELTA=%s\\n" "$(($1-tf_last))" >&2'
				: '    printf "\\nTURBOFILE_COPY_BYTES=%s\\n" "$1" >&2',
			'    tf_last=$1',
			'  fi',
			'}',
			'tf_sample() {',
			'  local tf_bytes=0 child= rest',
			'  tf_io "$1" || return 0',
			'  read -r child rest 2>/dev/null < "/proc/$1/task/$1/children" || :',
			'  if [ -n "$child" ]; then tf_io "$child" || :; fi',
			'  tf_emit "$tf_bytes"',
			'}'
		] : []),
		'run_with_heartbeat() {',
		'  exec 8<&0 9>&1',
		...(trackWrites ? ['  local tf_last=0 tf_ticks=0'] : []),
		'  coproc TURBOFILE_HEARTBEAT_COMMAND {',
		'    set +e; "$@" <&8 >&9; command_status=$?',
		...(trackWrites ? [
			'    tf_bytes=0; if [ "$command_status" = 0 ]; then tf_io "$BASHPID" || :; fi',
			'    printf "%s %s\\n" "$command_status" "$tf_bytes"'
		] : ['    printf "%s\\n" "$command_status"']),
		'    exit "$command_status"',
		'  }',
		'  command_pid=$TURBOFILE_HEARTBEAT_COMMAND_PID; status_fd=${TURBOFILE_HEARTBEAT_COMMAND[0]}; exec 8<&- 9>&-',
		'  is_command_running() { while IFS= read -r running_pid; do if [ "$running_pid" = "$command_pid" ]; then return 0; fi; done < <(jobs -pr); return 1; }',
		'  while true; do',
		'    command_status=',
		trackWrites
			? '    if IFS=" " read -r -t 0.25 command_status tf_final <&"$status_fd"; then'
			: '    if IFS= read -r -t 30 command_status <&"$status_fd"; then',
		...(trackWrites ? ['      tf_emit "$tf_final"'] : []),
		'      wait "$command_pid" 2>/dev/null || true; eval "exec ${status_fd}<&-"; return "$command_status"',
		...(trackWrites ? [
			'    elif [ "$?" -gt 128 ]; then',
			'      tf_sample "$command_pid"; tf_ticks=$((tf_ticks+1))',
			'      if ((tf_ticks%120)); then continue; fi'
		] : []),
		'    fi',
		'    if is_command_running; then printf "." >&2; continue; fi',
		'    command_status=0; wait "$command_pid" || command_status=$?; eval "exec ${status_fd}<&-"; return "$command_status"',
		'  done',
		'}'
	].join('\n');
}
