import { describe, expect, it } from 'vite-plus/test'
import { joinTask, splitTask, taskTitle } from './NewSessionForm'

describe('New session task text', () => {
  it('titles a task with details by its first line alone', () => {
    expect(taskTitle(joinTask('Fix the flaky checkout test', 'It times out on Safari only.'))).toBe('Fix the flaky checkout test')
  })
  it('leaves a one-line task to the server', () => {
    expect(taskTitle('Fix the flaky checkout test')).toBeUndefined()
    expect(taskTitle(joinTask('Fix it', ''))).toBeUndefined()
  })
  it('splits what it joins', () => {
    expect(splitTask(joinTask('Title', 'Line one\nLine two'))).toEqual({ title: 'Title', body: 'Line one\nLine two' })
  })
})
