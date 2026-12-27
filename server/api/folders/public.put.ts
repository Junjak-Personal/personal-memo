import { parsePublicInput, parseStrings } from '../../memo/input'
import { assertNotDemoMode } from '../../utils/demo-mode'

export default defineMemoHandler(async (event, store) => {
  assertNotDemoMode('폴더 외부 공개')
  const body = await readBody(event)
  const { path } = parseStrings(body, ['path'])
  return store.setFolderPublic(path, parsePublicInput(body))
})
