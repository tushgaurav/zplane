/** A file system error in words an end user understands, for a toast or an alert. */
export function fileErrorMessage(error: unknown, action: 'open' | 'save', name: string) {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
  switch (code) {
    case 'ENOENT':
      return action === 'open'
        ? `${name} could not be found. It may have been moved or deleted.`
        : `The folder for ${name} no longer exists. Choose another location.`
    case 'EACCES':
    case 'EPERM':
      return action === 'open'
        ? `Zplane does not have permission to open ${name}.`
        : `Zplane does not have permission to save ${name} there. Choose another location.`
    case 'EROFS':
      return `${name} is on a disk that cannot be written to. Choose another location.`
    case 'ENOSPC':
    case 'EDQUOT':
      return `There is not enough space on the disk to save ${name}.`
    case 'EISDIR':
      return `${name} is a folder, not a file.`
    case 'EBUSY':
      return `${name} is in use by another app. Close it there and try again.`
    default:
      return action === 'open' ? `${name} could not be opened.` : `${name} could not be saved.`
  }
}
