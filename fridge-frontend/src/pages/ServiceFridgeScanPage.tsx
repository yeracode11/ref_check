import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../shared/apiClient';
import { useAuth } from '../contexts/AuthContext';
import {
  getDisplayIdentifier,
  getEquipmentIndicator,
  getEquipmentIndicatorClasses,
  getEquipmentIndicatorLabel,
  getEquipmentMarkerColor,
  EquipmentStatus,
} from '../utils/fridgeUtils';
import { Card, Button, Badge } from '../components/ui/Card';
import { LoadingSpinner } from '../components/ui/Loading';
import { RepairWorkChecklist } from '../components/RepairWorkChecklist';
import { RepairWorksList } from '../components/RepairWorksList';
import { MxoRepairWorkKey } from '../constants/mxoRepairWorks';

type FridgeBrief = {
  _id: string;
  code: string;
  number?: string;
  name: string;
  address?: string;
  status?: EquipmentStatus;
  warehouseStatus?: string;
  brokenSince?: string | null;
  cityId?: { name: string } | null;
  clientInfo?: { inn?: string; name?: string } | null;
};

type RepairRow = {
  _id: string;
  repairDate: string;
  workType: string;
  completedWorks?: string[];
  replacedParts: string[];
  comment?: string;
  status: 'in_progress' | 'completed';
  completedAt?: string;
  isComplexRepair?: boolean;
  estimatedCostKzt?: number;
  technicianId?: { username?: string; fullName?: string };
};

type Props = {
  fridge: FridgeBrief;
  /** После QR — сразу показываем форму работ, без лишних кликов */
  autoOpenForm?: boolean;
};

function formatDate(dateString: string) {
  return new Date(dateString).toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Almaty',
  });
}

function formatMoney(kzt: number) {
  return new Intl.NumberFormat('ru-RU').format(kzt) + ' ₸';
}

export default function ServiceFridgeScanPage({ fridge: initialFridge, autoOpenForm = true }: Props) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [fridge, setFridge] = useState(initialFridge);
  const [repairs, setRepairs] = useState<RepairRow[]>([]);
  const [summary, setSummary] = useState<{
    totalRepairCostKzt: number;
    complexRepairCount: number;
    activeRepair: RepairRow | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(autoOpenForm);
  const [saving, setSaving] = useState(false);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [repairForm, setRepairForm] = useState<{
    completedWorks: MxoRepairWorkKey[];
    comment: string;
    completeImmediately: boolean;
    markFridgeWorking: boolean;
  }>({
    completedWorks: [],
    comment: '',
    completeImmediately: false,
    markFridgeWorking: false,
  });

  const loadData = async () => {
    try {
      setLoading(true);
      const [fridgeRes, historyRes] = await Promise.all([
        api.get(`/api/fridges/${initialFridge._id}`),
        api.get(`/api/fridges/${initialFridge._id}/history`),
      ]);
      setFridge({ ...initialFridge, ...fridgeRes.data });
      setRepairs(historyRes.data?.data || []);
      setSummary(historyRes.data?.summary || null);
      if (historyRes.data?.fridge) {
        setFridge((prev) => ({ ...prev, ...historyRes.data.fridge }));
      }
      setError(null);
    } catch (e: any) {
      setError(e?.response?.data?.error || e.message || 'Ошибка загрузки');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [initialFridge._id]);

  const activeRepair = summary?.activeRepair || repairs.find((r) => r.status === 'in_progress') || null;
  const indicator = getEquipmentIndicator(
    fridge.status,
    activeRepair?.replacedParts,
    activeRepair?.completedWorks,
  );
  const indicatorLabel = getEquipmentIndicatorLabel(
    fridge.status,
    activeRepair?.replacedParts,
    activeRepair?.completedWorks,
  );
  const markerColor = getEquipmentMarkerColor(indicator);

  const displayId = getDisplayIdentifier(
    { clientInfo: fridge.clientInfo, number: fridge.number, code: fridge.code, name: fridge.name },
    fridge.cityId?.name,
  );

  const handleSaveRepair = async () => {
    if (repairForm.completedWorks.length === 0) {
      alert('Отметьте хотя бы одну выполненную работу в чеклисте');
      return;
    }
    try {
      setSaving(true);
      setSaveSuccess(null);
      await api.post('/api/repairs', {
        fridgeId: fridge._id,
        completedWorks: repairForm.completedWorks,
        comment: repairForm.comment.trim() || undefined,
        completeImmediately: repairForm.completeImmediately,
        markFridgeWorking: repairForm.markFridgeWorking,
      });
      setRepairForm({ completedWorks: [], comment: '', completeImmediately: false, markFridgeWorking: false });
      setShowForm(autoOpenForm);
      setSaveSuccess('Запись о ремонте сохранена');
      await loadData();
    } catch (e: any) {
      alert(e?.response?.data?.error || e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleCompleteRepair = async (repairId: string) => {
    try {
      setCompletingId(repairId);
      await api.patch(`/api/repairs/${repairId}/complete`);
      await loadData();
    } catch (e: any) {
      alert(e?.response?.data?.error || e.message);
    } finally {
      setCompletingId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <LoadingSpinner />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl mx-auto px-4 py-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Ремонт по QR</h1>
        <p className="text-slate-500 mt-1 text-sm">Отметьте выполненные работы и сохраните</p>
      </div>

      {error && (
        <Card className="border-red-200 bg-red-50 text-red-700 text-sm">{error}</Card>
      )}

      <Card
        className={`border-2 border-l-[6px] ${
          indicator === 'purple'
            ? 'border-l-purple-600'
            : indicator === 'orange'
              ? 'border-l-orange-600'
              : 'border-l-blue-600'
        } ${getEquipmentIndicatorClasses(indicator)}`}
      >
        <div className="flex items-start gap-4">
          <div
            className="w-12 h-12 rounded-xl flex items-center justify-center text-xl shrink-0 border-2 border-white shadow"
            style={{ backgroundColor: markerColor }}
          >
            🧊
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-lg font-semibold text-slate-900">{fridge.name}</h2>
            {displayId && (
              <p className="text-sm font-mono text-slate-600 mt-0.5">{displayId}</p>
            )}
            <div className="flex flex-wrap gap-2 mt-2">
              <Badge className={getEquipmentIndicatorClasses(indicator)}>{indicatorLabel}</Badge>
            </div>
            {fridge.address && (
              <p className="text-sm text-slate-600 mt-2">📍 {fridge.address}</p>
            )}
          </div>
        </div>
      </Card>

      <Card>
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-slate-900">Выполненные работы</h3>
          {!autoOpenForm && (
            <Button type="button" onClick={() => setShowForm(!showForm)} className="text-sm">
              {showForm ? 'Скрыть форму' : '+ Записать ремонт'}
            </Button>
          )}
        </div>

        {showForm && (
          <div className="mb-6 p-4 bg-orange-50 border border-orange-200 rounded-lg space-y-3">
            <RepairWorkChecklist
              selected={repairForm.completedWorks}
              onChange={(completedWorks) => setRepairForm({ ...repairForm, completedWorks })}
            />
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Комментарий</label>
              <textarea
                value={repairForm.comment}
                onChange={(e) => setRepairForm({ ...repairForm, comment: e.target.value })}
                rows={2}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm resize-none"
                placeholder="Необязательно"
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={repairForm.completeImmediately}
                onChange={(e) => setRepairForm({
                  ...repairForm,
                  completeImmediately: e.target.checked,
                  markFridgeWorking: e.target.checked ? true : repairForm.markFridgeWorking,
                })}
              />
              Ремонт завершён
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={repairForm.markFridgeWorking}
                onChange={(e) => setRepairForm({ ...repairForm, markFridgeWorking: e.target.checked })}
              />
              <span>
                Исправен
                <span className="block text-xs text-slate-500 mt-0.5">
                  Холодильник рабочий (если ошибочно отмечен сломанным)
                </span>
              </span>
            </label>
            <Button type="button" disabled={saving} onClick={handleSaveRepair} className="w-full sm:w-auto">
              {saving ? 'Сохранение...' : 'Сохранить'}
            </Button>
          </div>
        )}

        {saveSuccess && (
          <div className="mb-4 text-sm text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2">
            {saveSuccess}
          </div>
        )}

        {repairs.length === 0 ? (
          <p className="text-sm text-slate-500 text-center py-6">Предыдущих записей о ремонте нет</p>
        ) : (
          <div className="space-y-3">
            {repairs.slice(0, 5).map((r) => (
              <div key={r._id} className="border border-slate-100 rounded-lg p-3 bg-slate-50">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs text-slate-500">{formatDate(r.repairDate)}</span>
                  <Badge className={r.status === 'completed' ? 'bg-green-100 text-green-700' : 'bg-orange-100 text-orange-700'}>
                    {r.status === 'completed' ? 'Завершён' : 'В работе'}
                  </Badge>
                </div>
                <RepairWorksList
                  completedWorks={r.completedWorks}
                  replacedParts={r.replacedParts}
                  workType={r.workType}
                  compact
                />
                {r.technicianId && (
                  <p className="text-xs text-slate-500 mt-1">
                    МХО: {r.technicianId.fullName || r.technicianId.username}
                  </p>
                )}
                {r.comment && (
                  <p className="text-xs text-slate-500 mt-1 italic">{r.comment}</p>
                )}
                {r.status === 'in_progress' && (
                  <button
                    type="button"
                    disabled={completingId === r._id}
                    onClick={() => handleCompleteRepair(r._id)}
                    className="mt-2 text-xs px-2 py-1 bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-50"
                  >
                    {completingId === r._id ? 'Сохранение...' : 'Завершить ремонт'}
                  </button>
                )}
              </div>
            ))}
            {repairs.length > 5 && (
              <p className="text-xs text-slate-500 text-center">Показаны последние 5 записей</p>
            )}
          </div>
        )}
      </Card>

      {summary && summary.totalRepairCostKzt > 0 && (
        <p className="text-xs text-slate-500 text-center">
          Оценка затрат по истории: {formatMoney(summary.totalRepairCostKzt)}
        </p>
      )}

      <Button type="button" variant="secondary" onClick={() => navigate('/fridges')} className="w-full">
        К списку холодильников
      </Button>

      <div className="bg-slate-50 rounded-lg p-3 text-xs text-slate-500 text-center">
        МХО: {user?.fullName || user?.username}
        {fridge.cityId?.name && ` · ${fridge.cityId.name}`}
      </div>
    </div>
  );
}
