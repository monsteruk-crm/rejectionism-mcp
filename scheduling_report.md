# Task Scheduling Report - 09:00 to 12:00 Window

**Goal:** Schedule three tasks (A, B, C) between 09:00 and 12:00.
**Durations:** A=60 min, B=45 min, C=30 min.
**Constraints:**

1.  B must follow A ($\text{Start}_B \ge \text{End}_A$).
2.  C must finish before B starts ($\text{End}_C \le \text{Start}_B$).
3.  Meeting Block: 10:00 - 10:30 (Unavailable).
4.  Only one task runs at a time.

---

## Deduced Schedule

**Conclusion:** A valid schedule exists, completing all tasks by 11:45.

| Task      | Duration | Start Time | End Time | Notes                                                                          |
| :-------- | :------- | :--------- | :------- | :----------------------------------------------------------------------------- |
| **A**     | 60 min   | 09:00      | 10:00    | Runs first. Ends exactly when the meeting starts.                              |
| _Meeting_ | N/A      | 10:00      | 10:30    | Blocked time, no activity.                                                     |
| **C**     | 30 min   | 10:30      | 11:00    | Starts immediately after the meeting block clears.                             |
| **B**     | 45 min   | 11:00      | 11:45    | Starts at $\text{Max}(\text{End}_A, \text{End}_C) = \text{Max}(10:00, 11:00)$. |

**Verification:**

- Total time used (excluding meeting): $60 + 30 + 45 = 135$ minutes.
- Time window available: 180 minutes (09:00 to 12:00).
- The schedule successfully meets all dependencies and avoids the blocked time slot, finishing at 11:45.

**Assessment:** The claim "Starting A at 09:00 allows everything to finish by 12:00" is **TRUE**.
