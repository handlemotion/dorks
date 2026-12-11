import { describe, expect, it } from 'vite-plus/test'
import { taskTitle } from './NewSessionForm'

describe('New session task title', () => {
  it('titles a task that runs past one line by its first line alone', () => {
    expect(taskTitle('Fix the flaky checkout test\nIt times out on Safari only.')).toBe('Fix the flaky checkout test')
    expect(taskTitle('Fix the flaky checkout test\n\nIt times out on Safari only.')).toBe('Fix the flaky checkout test')
  })
  it('leaves a one-line task to the server', () => {
    expect(taskTitle('Fix the flaky checkout test')).toBeUndefined()
    expect(taskTitle('Fix it\n\n  ')).toBeUndefined()
  })
})
