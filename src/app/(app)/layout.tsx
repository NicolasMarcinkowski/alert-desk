import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { Sidebar } from "@/components/layout/Sidebar";
import { MobileNav } from "@/components/layout/MobileNav";
import { Header } from "@/components/layout/Header";

export default async function AppLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await auth();
  if (!session?.user) {
    redirect("/login");
  }

  // Les alertes des plans suivis et des idées IA ne sont pas listées dans
  // /alertes : elles ne comptent pas dans la pastille du menu.
  const armed = { userId: session.user.id, state: "ARMED" } as const;
  const [allArmed, managedArmed] = await Promise.all([
    prisma.alertRule.count({ where: armed }),
    prisma.alertRule.count({
      where: {
        ...armed,
        OR: [
          { params: { path: ["managedBy"], equals: "plans" } },
          { params: { path: ["managedBy"], equals: "ideas" } },
        ],
      },
    }),
  ]);
  const alertCount = allArmed - managedArmed;

  return (
    <div className="flex min-h-screen">
      <Sidebar alertCount={alertCount} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header user={session.user} />
        <main className="min-w-0 flex-1 p-4 pb-24 lg:p-6 lg:pb-6">
          {children}
        </main>
      </div>
      <MobileNav alertCount={alertCount} />
    </div>
  );
}
