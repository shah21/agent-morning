#!/usr/bin/perl
# token-filter.pl <owner/repo>
# Reads `claude setup-token` output on stdin. Shows it on the terminal until the token
# starts, then hides the rest and shows "[signed in]" in its place. At the end it takes
# exactly one token from the output and writes it, with no newline, to
#   gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo <owner/repo>
# and exits with gh's status. With no token, or two different ones, it runs nothing and
# exits 3. It writes nothing to stdout or stderr itself.
use strict;
use warnings;

my $repo = shift // '';
exit 2 unless $repo =~ m{^[\w.-]+/[\w.-]+$};

my $target = defined $ENV{TOKEN_FILTER_DISPLAY} ? $ENV{TOKEN_FILTER_DISPLAY} : '/dev/tty';
my $display;
open($display, '>', $target) or open($display, '>', '/dev/null') or exit 2;
$display->autoflush(1);

my $P = 'sk-ant-';
my ($raw, $pending, $hidden) = ('', '', 0);
while (sysread(STDIN, my $chunk, 4096)) {
  $raw .= $chunk;
  next if $hidden;
  $pending .= $chunk;
  my $i = index($pending, $P);
  if ($i >= 0) {
    print $display substr($pending, 0, $i), "[signed in]\n";
    ($hidden, $pending) = (1, '');
    next;
  }
  # Hold back a tail that could be the start of the token prefix.
  my $keep = 0;
  for my $n (reverse 1 .. length($P) - 1) {
    if (length($pending) >= $n && substr($pending, -$n) eq substr($P, 0, $n)) { $keep = $n; last }
  }
  print $display substr($pending, 0, length($pending) - $keep);
  $pending = substr($pending, length($pending) - $keep);
}
print $display $pending unless $hidden;

$raw =~ s/\e\[[0-9;?]*[ -\/]*[@-~]//g;
$raw =~ s/\e\][^\a\e]*(?:\a|\e\\)//g;
$raw =~ s/\e.//g;
my %seen = map { $_ => 1 } $raw =~ /(sk-ant-oat01-[A-Za-z0-9_-]{80,})/g;
my @tokens = keys %seen;
if (@tokens != 1) {
  print $display "\xe2\x9c\x97 Couldn't find your Claude sign-in in the output. Try again.\n";
  exit 3;
}

open(my $gh, '|-', 'gh', 'secret', 'set', 'CLAUDE_CODE_OAUTH_TOKEN', '--repo', $repo) or exit 4;
print $gh $tokens[0];
close($gh);
exit($? == -1 ? 4 : ($? & 127) ? 1 : $? >> 8);
