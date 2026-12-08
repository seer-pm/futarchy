// One color per answer of a categorical market, shared by its chart, outcome
// list and trades: the ui-kit chart colors, which follow the theme (blue and
// pink first, like pass and fail).
const ANSWER_COLORS = [3, 4, 1, 5, 2, 6].map((n) => `var(--chart-${n})`);

export const answerColor = (index) => ANSWER_COLORS[index % ANSWER_COLORS.length];
