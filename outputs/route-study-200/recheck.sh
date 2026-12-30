set -eu
python3 recheck.py
wc -l picked.in
c++ -std=c++20 -O3 -Wall -Wextra -Werror -isystem "$(xcrun --show-sdk-path)/usr/include/c++/v1" again.cpp -o again
for i in {0..7}; do ./again "again$i.log" <"$i.in" >"again$i.check" & done
wait
cat again?.check |cmp - moves.txt
wc -l again?.log
