# GPT Image 2 绘图 Web 应用

一个基于第三方 OpenAI 兼容 `/v1/images/generations` 接口的小型绘图应用。应用默认请求：

```text
https://www.packyapi.com/v1/images/generations
```

## 启动

```bash
node server.mjs
```

打开：

```text
http://localhost:5173
```

## 令牌

推荐把令牌放在服务端环境变量中：

```bash
PACKY_API_TOKEN="你的Sora分组令牌" node server.mjs
```

也可以直接在页面里输入令牌。页面输入的令牌只会随本次生成请求发送给本地代理接口，不会写入源码或本地存储。

## 环境变量

```bash
PORT=5173
HOST=127.0.0.1
PACKY_API_TOKEN="你的Sora分组令牌"
PACKY_API_URL="https://www.packyapi.com/v1/images/generations"
UPSTREAM_TIMEOUT_MS=300000
```

## 已支持参数

- `model`: 固定为 `gpt-image-2`
- `prompt`: 图片描述
- `size`: 常用尺寸、`auto` 或符合限制的自定义尺寸
- `quality`: `low`、`medium`、`high`、`auto`
- `output_format`: 固定为 `png`
- `response_format`: 默认请求 `b64_json`，同时兼容接口实际返回的 `url`
- `n`: 1 到 4
