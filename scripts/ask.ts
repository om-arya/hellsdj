import { createInterface } from 'node:readline/promises'

export const canAsk = () => !!process.stdin.isTTY && !!process.stdout.isTTY

async function ask(question: string) {
  const io = createInterface({ input: process.stdin, output: process.stdout })
  const quit = () => { console.log('\nCancelled.'); process.exit(130) }
  io.on('close', quit)
  const answer = await io.question(question)
  io.off('close', quit)
  io.close()
  return answer.trim()
}

export async function confirm(question: string) {
  if (!canAsk()) throw new Error('This needs a yes in the terminal, so run it there directly.')
  return /^y(es)?$/i.test(await ask(`${question} (y/N) `))
}

/** Lets the person pick from a numbered list. Empty when they skip. */
export async function choose<T>(about: string, options: T[], line: (o: T) => string, join = false): Promise<T[]> {
  const list = options.map((o, i) => `  ${i + 1}. ${line(o)}`).join('\n')
  if (!canAsk()) throw new Error(`${about}\n${list}\nRun this in a terminal to choose one.`)
  console.log(`${about}\n${list}`)
  for (;;) {
    const answer = await ask(`Which one? Number${join ? ' (join two profiles of one artist with +)' : ''}, or Enter to skip: `)
    if (!answer) return []
    const picks = answer.split(join ? '+' : /$^/).map((n) => options[Number(n) - 1])
    if (picks.every((p) => p !== undefined)) return [...new Set(picks)]
    console.log(`Type a number from 1 to ${options.length}.`)
  }
}
