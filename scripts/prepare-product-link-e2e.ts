import { loadConfig } from "../src/config";
import { initMySQL, closeMySQL } from "../src/db/connection";
import { registerUser } from "../src/db/users";
import { createProduct } from "../src/db/products";
import { upsertEdaProject } from "../src/db/edaProjects";

const config = loadConfig();
await initMySQL(config.mysql);

const password = "ProductLink123!";
const user = await registerUser(`eda_link_${Date.now()}`, password, false, null);
const product = await createProduct(user.id, {
  name: "产品关联测试",
  brief: "test",
});

const project = await upsertEdaProject(user.id, {
  deviceId: "test-device-product-link",
  pathHash: "a".repeat(64),
  name: "link-test",
  projection: { counts: { sheets: 1, components: 2, nets: 3 } },
});

console.log(
  JSON.stringify({
    userId: user.id,
    username: user.username,
    password,
    productId: product.id,
    projectId: project.id,
  }),
);

await closeMySQL();
