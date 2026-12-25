#!/bin/sh
set -eu

pi_node=${ENSEMBLE_PI_CLI_NODE:?builtin Pi Node.js executable was not configured}
pi_cli=${ENSEMBLE_PI_CLI_EXECUTABLE:?builtin Pi CLI was not configured}
pi_permission_ext=${ENSEMBLE_PI_PERMISSION_EXTENSION:?builtin Pi permission extension was not configured}
pi_sandbox_ext=${ENSEMBLE_PI_SANDBOX_EXTENSION:?builtin Pi sandbox extension was not configured}
pi_judge_ext=${ENSEMBLE_PI_JUDGE_EXTENSION:?builtin Pi judge extension was not configured}
pi_home=${ENSEMBLE_PI_CLI_HOME:?builtin Pi CLI HOME was not configured}
pi_userprofile=${ENSEMBLE_PI_CLI_USERPROFILE:-$pi_home}

HOME=$pi_home
USERPROFILE=$pi_userprofile
export HOME USERPROFILE

unset ENSEMBLE_PI_CLI_NODE
unset ENSEMBLE_PI_CLI_EXECUTABLE
unset ENSEMBLE_PI_PERMISSION_EXTENSION
unset ENSEMBLE_PI_SANDBOX_EXTENSION
unset ENSEMBLE_PI_JUDGE_EXTENSION
unset ENSEMBLE_PI_CLI_HOME
unset ENSEMBLE_PI_CLI_USERPROFILE
unset PI_ACP_PI_COMMAND

if [ "${ENSEMBLE_PI_PROJECT_TRUSTED:-0}" = 1 ]; then
  pi_trust=--approve
else
  pi_trust=--no-approve
fi
unset ENSEMBLE_PI_PROJECT_TRUSTED
exec "$pi_node" "$pi_cli" -e "$pi_sandbox_ext" -e "$pi_judge_ext" -e "$pi_permission_ext" "$pi_trust" "$@"
