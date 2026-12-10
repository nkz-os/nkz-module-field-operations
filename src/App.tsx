import React, { useState } from 'react';
import { useTranslation } from '@nekazari/sdk';
import OperationsDashboard from './components/OperationsDashboard';
import OperationDetail from './components/OperationDetail';
import { useParcelNames } from './hooks/useParcelNames';
import { parcelLabel } from './lib/parcelName';
import type { Operation } from './components/OperationCard';

const App: React.FC = () => {
  const { t } = useTranslation('field-operations');
  const { parcels, reload: reloadParcels } = useParcelNames();
  const parcelOf = (op: Operation) => parcelLabel(op, parcels, t);
  const [selectedOp, setSelectedOp]   = useState<Operation | null>(null);
  const [refreshKey, setRefreshKey]   = useState(0);

  function handleSaved() {
    setRefreshKey(k => k + 1);
  }

  return (
    <div className="flex h-full" style={{ minHeight: 'calc(100vh - 120px)' }}>
      <div className="w-full h-full overflow-hidden">
        <OperationsDashboard
          key={refreshKey}
          parcelOf={parcelOf}
          onRefresh={reloadParcels}
          onSelectOperation={op => setSelectedOp(op)}
        />
      </div>

      {selectedOp && (
        <OperationDetail
          operation={selectedOp}
          parcel={parcelOf(selectedOp)}
          onClose={() => setSelectedOp(null)}
          onSaved={handleSaved}
        />
      )}
    </div>
  );
};

export default App;
