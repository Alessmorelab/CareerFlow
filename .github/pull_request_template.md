## 改了什么，为什么

## 怎么验证的

- [ ] `ruff check src tests`、`pytest` 通过
- [ ] 改了界面：`npx tsc --noEmit`、`npm test`、`npm run build` 通过，并在浏览器里看过
- [ ] 改了采集、投递、监测、导出或启动：`CAREERFLOW_E2E=1 pytest tests/e2e` 通过
- [ ] 用户能感觉到的变化写进了 `CHANGELOG.md`
