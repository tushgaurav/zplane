import { analyze, type CheckInput } from './analysis'

self.onmessage = ({ data }: MessageEvent<CheckInput>) => {
  try {
    self.postMessage({ result: analyze(data) })
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : 'Unable to analyze the selected object.',
    })
  }
}
