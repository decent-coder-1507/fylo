import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const MAX_ATTEMPTS = 3;

const isConnectionError = (error: any) =>
    ["P1001", "P2024", "ECONNRESET", "ECONNREFUSED"].includes(error?.code) ||
    /Can't reach database server|Connection terminated|timeout exceeded|Connection reset/i.test(error?.message ?? "");

async function withRetries<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await work();
        } catch (error: any) {
            if (attempt >= MAX_ATTEMPTS || !isConnectionError(error)) throw error;
            console.warn(`⚠️ Lost the database connection (attempt ${attempt} of ${MAX_ATTEMPTS}): ${error.message}`);
            await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
        }
    }
}

/** Opening a connection can always be repeated, because nothing has run on it yet. */
class RetryingPool extends pg.Pool {
    // pg calls this both ways: with a callback, and for a promise
    connect(callback?: any): any {
        const connection = withRetries(() => super.connect());
        if (!callback) return connection;
        connection.then((client) => callback(undefined, client, client.release), (error) => callback(error, undefined, () => {}));
    }
}

const createPrismaClient = () => {
    const pool = new RetryingPool({
        connectionString: process.env.DATABASE_URL,
        max: 10,
        idleTimeoutMillis: 10_000, // Close idle connections before a load balancer drops them silently
        connectionTimeoutMillis: 15_000,
        keepAlive: true,
    });

    // Without a listener, losing an idle connection would stop the process. The error itself carries the connection's settings, so only log its message
    pool.on("error", (error) => console.error("⚠️ Lost an idle database connection:", error.message));

    return new PrismaClient({ adapter: new PrismaPg(pool) }).$extends({
        query: {
            /**
             * A write may have been done before the connection was lost, and one statement of a transaction repeated
             * on its own runs outside it. So only reads that stand alone are repeated.
             */
            $allOperations({ operation, args, query, ...rest }) {
                const inTransaction = Boolean((rest as any).__internalParams?.transaction);
                const isRead = /^(find|count|aggregate|groupBy)/.test(operation);
                return isRead && !inTransaction ? withRetries(() => query(args)) : query(args);
            },
        },
    });
};

declare global {
    var prismaGlobal: undefined | ReturnType<typeof createPrismaClient>;
}

const prisma = globalThis.prismaGlobal ?? createPrismaClient();
globalThis.prismaGlobal = prisma;

export default prisma;
