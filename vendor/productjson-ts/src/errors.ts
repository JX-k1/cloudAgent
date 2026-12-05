/** 与 Python 版 pj/errors.py 对齐的两个异常类型。 */

/** spec 本身有问题（缺字段、模组不存在、引脚功能非法……）。 */
export class SpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpecError";
  }
}

/** data/ 下的字典缺失或损坏。 */
export class DataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DataError";
  }
}
