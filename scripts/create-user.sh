#!/usr/bin/env bash
# Creates a sign-in user in the Spot Monitor user pool, or sets a new password for one that exists.
#
#   scripts/create-user.sh <user name>        the password is read from standard input
#
# In a terminal the password is typed twice and not shown. Otherwise one line is read:
#   printf '%s' "$password" | scripts/create-user.sh <user name>
#
# The password is never a command argument (a second argument is refused), an exported
# variable, a file on disk or a line of output. It goes to the AWS CLI on standard input:
# the --password argument below is the path file:///dev/stdin, not the password.
# The pool asks for 8 or more characters with upper case, lower case and a digit.
set -u
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/deploy.sh"

# "@" lets the name have the form of an email address. The pool has no email alias, so the
# name is stored as typed and nothing is sent to that address.
if [ "$#" != 1 ] || ! [[ "$1" =~ ^[A-Za-z0-9._@-]{1,64}$ ]]; then
  echo "usage: $0 <user name>   (letters, digits, dot, underscore, hyphen and @; the password comes on standard input, never as an argument)" >&2
  exit 2
fi
user=$1
load_env || exit 1
pool=$(stack_output "$CORE_STACK" UserPoolId) || exit 1
if [ -z "$pool" ]; then echo "deploy core first: UserPoolId is missing" >&2; exit 1; fi

if [ -t 0 ]; then
  read -rs -p "Password for $user: " first; echo
  read -rs -p "Once more: " second; echo
  if [ "$first" != "$second" ]; then echo "the two entries differ; nothing was changed" >&2; exit 1; fi
  unset second
else
  # a last line without a line break is still read
  IFS= read -r first || true
fi
if [ -z "$first" ]; then
  echo "no password on standard input; nothing was changed" >&2
  exit 1
fi

if aws cognito-idp admin-get-user --region "$AWS_REGION" --user-pool-id "$pool" --username "$user" >/dev/null 2>&1; then
  echo "user $user exists: setting a new password"
else
  # no message is sent; the temporary password Cognito makes is replaced below
  aws cognito-idp admin-create-user --region "$AWS_REGION" --user-pool-id "$pool" --username "$user" \
    --message-action SUPPRESS >/dev/null || exit 1
  echo "user $user created"
fi

# printf is a shell builtin, so the password is in no process's arguments
if printf '%s' "$first" \
    | aws cognito-idp admin-set-user-password --region "$AWS_REGION" --user-pool-id "$pool" --username "$user" \
        --permanent --password file:///dev/stdin; then
  echo "password set. Sign in at the Spot Monitor address as $user."
else
  echo "the password was not set (see the message above). Run this script again with another password." >&2
  exit 1
fi
