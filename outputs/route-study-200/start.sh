set -eu
node --experimental-strip-types inputs.mjs
c++ -std=c++20 -O3 -Wall -Wextra -Werror -isystem "$(xcrun --show-sdk-path)/usr/include/c++/v1" probe.cpp -o probe
cat ?.in | ./probe /dev/null replay > moves.txt
wc -l moves.txt
for i in {0..7}; do ./probe "$i.log" <"$i.in" >"$i.check" & done
wait
cat ?.check |cmp - moves.txt
wc -l ?.log
