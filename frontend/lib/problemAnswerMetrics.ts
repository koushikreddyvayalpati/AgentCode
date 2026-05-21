/** Quality / length hints for the answer editor (shared: deferred chrome + progress meter). */
export function getQualitySignal(
  len: number,
  type: string
): { label: string; color: string; hint: string } {
  const min = type === 'design' ? 600 : type === 'build' ? 500 : 300
  const good = type === 'design' ? 1200 : type === 'build' ? 900 : 600
  if (len === 0) return { label: 'empty', color: '#d6d3d1', hint: 'Start writing your answer' }
  if (len < min)
    return {
      label: 'too short',
      color: '#b91c1c',
      hint: `Scores below 40 at this length — need at least ${min} chars for ${type} problems`,
    }
  if (len < good)
    return {
      label: 'getting there',
      color: '#a16207',
      hint: 'Add more depth — specifics, code snippets, and edge cases improve your score',
    }
  return { label: 'solid length', color: '#15803d', hint: 'Good length — now focus on specifics, not volume' }
}
