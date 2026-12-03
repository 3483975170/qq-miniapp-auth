/**
 * 统一构造带 HTTP 语义的错误。
 *
 * 旧代码到处是 `const error = new Error(...); error.status = 409; error.code = "XXX"`，
 * 这里收敛成一个工厂，路由层只认 status / code / payload / task 四个字段。
 */
export function httpError(message, status = 500, extra = {}) {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extra);
  return error;
}

/** 给已有 error 补状态码，已存在则保留。 */
export function withStatus(error, status) {
  if (!error.status) error.status = status;
  return error;
}
