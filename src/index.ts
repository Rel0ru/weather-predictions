import { handleHttp } from "./web/router";
import { runSchedule } from "./schedule";

export { KalshiStream } from "./stream/kalshiStream";

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runSchedule(env, controller.scheduledTime));
  },
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleHttp(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
