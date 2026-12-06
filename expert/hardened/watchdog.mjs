// 安全版：不做进程自重启，不派生任何子进程。
export function shouldRestart() {
  return false;
}

export function restartSelf() {
  return false;
}
