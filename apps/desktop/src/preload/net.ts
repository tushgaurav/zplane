import { ipcRenderer } from 'electron'
import { createNetApi } from '../net/api.ts'

export const netApi = createNetApi(ipcRenderer)
