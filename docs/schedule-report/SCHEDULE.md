# Task Schedule Report

## Constraints

- **A**: 60 min
- **B**: 45 min, must follow A (starts after A ends)
- **C**: 30 min, must finish before B starts
- **Meeting block**: 10:00–10:30
- **Window**: 09:00–12:00

## Valid Schedule

| Time        | Task | Duration      |
| ----------- | ---- | ------------- |
| 09:00–10:00 | A    | 60 min        |
| 10:00–10:30 | —    | Meeting block |
| 10:30–11:00 | C    | 30 min        |
| 11:00–11:45 | B    | 45 min        |

## Conclusion

Everything completes at **11:45**, well before the 12:00 deadline. Starting A at 09:00 is necessary and sufficient for a valid schedule. Any other start time for A makes the constraints unsatisfiable within the window.

**Claim "Starting A at 09:00 allows everything to finish by 12:00" → TRUE.**

_Report generated: 2026-09-11_
