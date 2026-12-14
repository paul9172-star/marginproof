import { CsvImport } from '@/components/CsvImport';
import { Toolbar } from '@/components/Toolbar';
import { currentMode } from '@/lib/data';

export default async function ImportPage() {
  return (
    <>
      <Toolbar section="CSV 업로드" page="즉시 분석" showGlobal={false} />
      <div className="px-4 py-5 sm:px-8 sm:py-6">
        <CsvImport mode={await currentMode()} />
      </div>
    </>
  );
}
