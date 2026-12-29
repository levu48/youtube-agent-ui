import { ArchivedBanner } from "@/components/project-manage";

/** Every page of a project: an archived project says so, with Unarchive and Delete. */
export default function ProjectLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <ArchivedBanner />
      {children}
    </>
  );
}
