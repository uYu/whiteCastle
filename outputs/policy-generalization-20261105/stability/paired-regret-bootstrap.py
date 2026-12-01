"""Seed-paired percentile intervals for fixed, predeclared diagnostic contrasts.

Intervals describe seed sampling uncertainty conditional on this initialization,
fixed epoch and candidate generator. They do not select a model or estimate
playing strength. Candidate chains are never resampled as independent data.
"""
import argparse
import hashlib
import json
import math
import pathlib

import numpy as np

BOOTSTRAP_SEED = 20261105
REPLICATES = 10000


def by_seed(rows):
    grouped = {}
    for row in rows:
        seed, value = row["seed"], row["expectedRegret"]
        if isinstance(seed, bool) or not isinstance(seed, int) or not math.isfinite(value):
            raise ValueError("Each diagnostic row needs an integer seed and a finite expectedRegret")
        grouped.setdefault(seed, []).append(float(value))
    return {seed: float(np.mean(values)) for seed, values in grouped.items()}


def paired_bootstrap(before_rows, after_rows, expected_seeds=None):
    before, after = by_seed(before_rows), by_seed(after_rows)
    if not before or before.keys() != after.keys():
        raise ValueError("Paired comparisons require identical, nonempty seed groups")
    seeds = sorted(before)
    if expected_seeds is not None and seeds != sorted(expected_seeds):
        raise ValueError("Evaluation seed groups differ from the frozen protocol cohort")
    differences = np.asarray([after[seed] - before[seed] for seed in seeds])
    # Reinitializing this generator also gives each contrast on a common cohort
    # exactly the same bootstrap seed indices, independent of report order.
    random = np.random.default_rng(BOOTSTRAP_SEED)
    draws = random.integers(0, len(seeds), size=(REPLICATES, len(seeds)))
    means = differences[draws].mean(axis=1)
    low, high = np.quantile(means, [.025, .975], method="linear")
    return {"seedGroups": len(seeds), "beforeMeanExpectedRegret": float(np.mean(list(before.values()))),
            "afterMeanExpectedRegret": float(np.mean(list(after.values()))),
            "meanPairedDifferenceAfterMinusBefore": float(differences.mean()),
            "percentile95": {"low": float(low), "high": float(high)},
            "seedCounts": {"improved": int(np.sum(differences < 0)), "worsened": int(np.sum(differences > 0)),
                           "unchanged": int(np.sum(differences == 0))},
            "perSeed": [{"seed": seed, "beforeExpectedRegret": before[seed], "afterExpectedRegret": after[seed],
                         "differenceAfterMinusBefore": float(difference)} for seed, difference in zip(seeds, differences)]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    folder = pathlib.Path(__file__).resolve().parent
    parser.add_argument("--input", type=pathlib.Path, default=folder.parent / "fits/generalization.json")
    parser.add_argument("--output", type=pathlib.Path, default=folder / "paired-regret-intervals.json")
    args = parser.parse_args()
    raw = args.input.read_bytes()
    report = json.loads(raw)
    protocol = report["protocol"]
    fits = {(fit["head"], fit["trainSize"]): fit for fit in report["fits"]}
    if len(fits) != 4 or protocol["epochs"] != 300:
        raise ValueError("Expected the four fixed-final-epoch diagnostic fits")
    contrasts = []
    comparisons = [(head, "small24", head, "expanded67") for head in ("additive-relu", "bilinear-tanh")]
    comparisons.append(("additive-relu", "expanded67", "bilinear-tanh", "expanded67"))
    for before_head, before_size, after_head, after_size in comparisons:
        before, after = fits[(before_head, before_size)], fits[(after_head, after_size)]
        for cohort in ("allValidation", "ood"):
            paired = paired_bootstrap(before["evaluations"][cohort]["rows"], after["evaluations"][cohort]["rows"],
                                      expected_seeds=protocol["cohorts"][cohort])
            contrasts.append({"before": {"head": before_head, "training": before_size},
                              "after": {"head": after_head, "training": after_size}, "cohort": cohort, **paired})
    result = {"scope": "Paired uncertainty descriptions for six predeclared fixed diagnostic comparisons",
              "input": str(args.input.resolve()), "inputSha256": hashlib.sha256(raw).hexdigest(),
              "analysisSourceSha256": hashlib.sha256(pathlib.Path(__file__).read_bytes()).hexdigest(),
              "bootstrap": {"seed": BOOTSTRAP_SEED, "replicates": REPLICATES, "method": "paired percentile bootstrap, linear quantiles",
                            "resamplingUnit": "original environment seed, averaging rows within seed before resampling",
                            "interval": [0.025, 0.975]},
              "signConvention": "after minus before expected terminal regret; negative values favor after",
              "selection": "No fit, epoch, learning rate or seed is selected from these intervals",
              "limitations": ["Conditional on one initialization, one optimizer protocol and retained C++ candidate chains",
                              "Only 10 OOD seed groups; percentile intervals can be unstable for small cohorts",
                              "Six descriptive intervals are unadjusted for simultaneous coverage",
                              "The archive contains multiple related diagnostic observations, not independent full-game win-rate trials"],
              "contrasts": contrasts}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n")
    print(json.dumps({"contrasts": len(contrasts), "bootstrapSeed": BOOTSTRAP_SEED, "replicates": REPLICATES,
                      "output": str(args.output.resolve())}, ensure_ascii=False))


if __name__ == "__main__":
    main()
