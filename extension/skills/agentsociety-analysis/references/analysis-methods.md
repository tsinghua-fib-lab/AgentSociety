# Analysis Methods

Pick the lightest method that can support the claim.

## Method Hints

- Descriptive statistics first: counts, shares, averages, medians, ranges, and simple group splits should come before inferential claims.
- Correlation: use only when both variables have enough non-null support and the relationship matters to the question.
- Group comparison: compare effect size and practical difference, not only p-values.
- Time trend: verify ordering, missing intervals, and whether smoothing hides meaningful variance.
- Categorical patterns: use frequency tables before jumping to more complex modeling.
- Inequality or concentration: use distribution summaries or inequality metrics only when the hypothesis is actually about spread or concentration.
- Cross-experiment comparison: align metrics, sample scope, and run conditions before drawing comparison charts; identical filenames do not imply identical semantics.
- Multi-seed or replicated runs: prefer seed-aware summaries or interval plots over reporting one lucky run.

## Choosing a reference

| Research goal | What would make the result informative? |
| --- | --- |
| Replicate a study | Recompute its estimand with the original population, treatment, time window and denominator. Explain material differences in any of these. |
| Simulate human behavior | Compare with the same person's held-out decisions, a population reference and a simple personal habit on the same tasks. |
| Forecast | Use information observable at forecast time. Evaluate the eventual outcomes and the reliability of the probabilities. |
| Distinguish mechanisms | Find conditions where competing accounts predict different actions or intermediate observations. |
| Discover ideas | Record how the pattern was found and which new evidence could disconfirm it. |
| Evaluate a policy | Compare target outcomes, costs and constraints for the affected groups; report who gains and who loses. |
| Improve the system | Replay the delivery or scoring failure and use separate validation material to check improvement, regressions and costs. |

## Paired decisions and incomplete returns

For alternatives evaluated on the same decisions, match the person, situation and item before comparing. Count cases where only the candidate succeeded and cases where only the reference succeeded. Summarize repeated items within the registered independent unit; show how often the comparison improves or worsens across units. A single matched unit supports a descriptive difference. A bootstrap interval across units requires observed variation between independent units to estimate uncertainty.

If arms have different response coverage, keep the frozen comparison and give its paired denominator. A comparison on jointly observed items can retain partial participants when its weighting and inclusion rules are explicit. For a bounded outcome, also compute the lowest and highest difference compatible with all registered positions and their original weights. Label these as missing-outcome bounds. Separate changes in delivery or parsing from changes in decisions.

For probabilistic predictions, compare probability error with a simple reference and check how often high-confidence predictions are correct. Assess any recalibration on separate outcomes and verify its scope when the available inputs change. When alternative reference assignments reuse the same people or observations, their spread describes sensitivity to the assignment.

## Interpretation Constraints

- Simulation outputs are synthetic evidence, not direct real-world proof.
- Distinguish observation, association, and causal claims explicitly.
- If data quality is weak, downgrade the strength of the conclusion rather than forcing a stronger method.
- Separate environment mechanics, agent behavior, and aggregate outcomes; avoid collapsing all three into one causal sentence.
- When a claim depends on derived metrics, keep the formula or aggregation rule beside the finding or in the appendix artifact table.
