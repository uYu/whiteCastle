set -eu
src=${1:-../garden-engine-v1}
name=$(awk '/^namespace / {x=$2} /inline double bridgeChance/ {print x;exit}' "$src/die.cpp")
c++ -std=c++20 -Wall -Wextra -Werror -Wpedantic -isystem "$(xcrun --show-sdk-path)/usr/include/c++/v1" -I"$src" -DGARDEN_NAMESPACE="$name" test.cpp -o test
./test
