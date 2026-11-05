import { useCallback, useEffect, useMemo, useState } from 'react';
import { LogOut, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { FilterState, ProjectCategory, PropertyListing } from '../types';
import { fetchListingsFromCloudSql, createListingInCloudSql, updateListingInCloudSql, deleteListingFromCloudSql } from '../services/api';
import { ownerAssignmentSettings, type OwnerAssignmentSettings } from '../services/ownerListings';
import { evaluateListingExpiry } from '../utils/dateUtils';
import { OwnerListingSheet } from './OwnerListingSheet';
import { MasterPropertyGrid } from './MasterPropertyGrid';
import { ListingFormModal } from './Modals/ListingFormModal';
import { PropertyDetailsModal } from './Modals/PropertyDetailsModal';
import type { WarningKey } from '../utils/dailyWork';

type AgentTab = 'owners' | 'listings';
type ListingKind = 'all' | 'Rental' | 'Subsale Direct Listing (SSDL)';

const initialFilters: FilterState = {
  searchQuery: '', projectCategory: 'All', category: 'All', status: 'All',
  renewStatus: 'All', tenure: 'All', pm: 'All', location: 'All',
  sortBy: 'id', sortOrder: 'desc',
};

/** A restricted workspace that reuses the same owner and listing editors as the main app. */
export function AgentWorkspace() {
  const { user, logout } = useAuth();
  const [tab, setTab] = useState<AgentTab>('owners');
  const [listingKind, setListingKind] = useState<ListingKind>('all');
  const [listings, setListings] = useState<PropertyListing[]>([]);
  const [filters, setFilters] = useState<FilterState>(initialFilters);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [settings, setSettings] = useState<OwnerAssignmentSettings>({ rules: [], agents: [] });
  const [detail, setDetail] = useState<PropertyListing | null>(null);
  const [editing, setEditing] = useState<PropertyListing | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);

  const refresh = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [rows, assignment] = await Promise.all([fetchListingsFromCloudSql(), ownerAssignmentSettings()]);
      setListings(rows); setSettings(assignment);
    } catch (e) { setError((e as Error).message || 'Unable to load your listings.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const ownRule = settings.rules.find(rule => rule.userId === user?.id);
  const shownListings = useMemo(() => listings.filter(row =>
    row.projectCategory === 'Rental' || row.projectCategory === 'Subsale Direct Listing (SSDL)'
  ).filter(row => listingKind === 'all' || row.projectCategory === listingKind), [listings, listingKind]);
  const updateFilters = (patch: Partial<FilterState>) => setFilters(previous => ({ ...previous, ...patch }));

  const saveListing = async (listing: PropertyListing) => {
    const checked = evaluateListingExpiry(listing);
    if (editing) {
      const fields = ['property','projectCategory','location','tenure','pm','negotiator','agent','noTel','availableUnits','status','date','renewStatus','notes','propertyGuruRepostDate','propertyGuruRepostMode','isPriority'] as const;
      const changes = Object.fromEntries(fields.filter(key => checked[key] !== editing[key]).map(key => [key, checked[key]]));
      if (!Object.keys(changes).length) return;
      const saved = await updateListingInCloudSql(editing.id, { ...changes, version: editing.version }, null, user?.displayName || user?.username);
      setListings(rows => rows.map(row => row.id === saved.id ? saved : row));
    } else {
      const { id: _id, ...input } = checked;
      const saved = await createListingInCloudSql(input, null, user?.displayName || user?.username);
      setListings(rows => [...rows, saved]);
    }
    setFormOpen(false); setEditing(null);
  };
  const updateField = async (id: number, field: keyof PropertyListing, value: string | boolean, version?: number) => {
    const current = listings.find(row => row.id === id); if (!current) return;
    const saved = await updateListingInCloudSql(id, { [field]: value, version: version ?? current.version }, null, user?.displayName || user?.username);
    setListings(rows => rows.map(row => row.id === saved.id ? saved : row));
  };
  const batchUpdate = async (ids: number[], updates: Partial<PropertyListing>) => {
    const results = await Promise.allSettled(ids.map(id => updateListingInCloudSql(id, { ...updates, version: listings.find(row => row.id === id)?.version }, null, user?.displayName || user?.username)));
    const saved = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    setListings(rows => rows.map(row => saved.find(item => item.id === row.id) || row));
    if (results.some(result => result.status === 'rejected')) setError('Some changes could not be saved. Refresh and review the affected listings.');
  };
  const archiveListing = async (id: number) => {
    const row = listings.find(item => item.id === id); if (!row) return;
    if (!window.confirm(`Archive “${row.property}”? Its details and history will be retained.`)) return;
    await deleteListingFromCloudSql(id, null, user?.displayName || user?.username, row.version);
    setListings(rows => rows.filter(item => item.id !== id));
  };
  const archiveMany = async (ids: number[]) => {
    const targets = listings.filter(row => ids.includes(row.id));
    if (!targets.length || !window.confirm(`Archive ${targets.length} selected listings? Their details and history will be retained.`)) return;
    const results = await Promise.allSettled(targets.map(row => deleteListingFromCloudSql(row.id, null, user?.displayName || user?.username, row.version)));
    const archived = new Set(targets.filter((_row,index) => results[index].status === 'fulfilled').map(row => row.id));
    setListings(rows => rows.filter(row => !archived.has(row.id)));
    if (results.some(result => result.status === 'rejected')) setError('Some listings could not be archived. Refresh and review the remaining rows.');
  };
  const ignoreWarning = async (row: PropertyListing, key: WarningKey, ignore: boolean) => {
    const current = row.ignoredDataWarnings || [];
    const ignoredDataWarnings = ignore ? [...new Set([...current, key])] : current.filter(item => item !== key);
    const saved = await updateListingInCloudSql(row.id, { ignoredDataWarnings, version: row.version });
    setListings(rows => rows.map(item => item.id === saved.id ? saved : item));
  };

  return <div className="flex min-h-[100dvh] w-full flex-col bg-slate-100 text-slate-900 md:h-[100dvh] md:overflow-hidden">
    <header className="shrink-0 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-wider text-indigo-600">Agent workspace</p><h1 className="text-xl font-bold">Property Listing Tracker</h1><p className="text-sm text-slate-600">{user?.displayName || user?.username}{ownRule ? ` · ${ownRule.areas.join(', ')}` : ''}</p></div>
        <div className="flex gap-2"><button className="ui-button inline-flex items-center gap-2" onClick={() => { void refresh(); setRefreshVersion(value => value + 1); }} disabled={loading}><RefreshCw size={15}/>Refresh</button><button className="ui-button inline-flex items-center gap-2" onClick={() => void logout()}><LogOut size={15}/>Sign out</button></div>
      </div>
      <nav className="mt-3 flex gap-2" aria-label="Agent workspace sections">
        {([['owners', 'Owner Listings'], ['listings', 'My Listings']] as const).map(([key, label]) => <button key={key} className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === key ? 'bg-indigo-700 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`} aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}>{label}{key === 'listings' ? ` (${shownListings.length})` : ''}</button>)}
      </nav>
    </header>
    {error && <div role="alert" className="m-3 rounded-lg bg-rose-50 px-4 py-2 text-sm text-rose-800">{error} <button className="underline" onClick={() => void refresh()}>Try again</button></div>}
    <main className="flex min-h-0 flex-1 flex-col">
      {tab === 'owners' ? <OwnerListingSheet onListingsChanged={() => { void refresh(); setRefreshVersion(value => value + 1); }}/> : <>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3">
          <div><h2 className="font-bold">My Listings</h2><p className="text-xs text-slate-500">Your Rental and Subsale Direct Listing records. Converted owner listings appear here automatically.</p></div>
          <div className="flex gap-2" role="group" aria-label="Filter my listing category">
            {([['all','All'],['Rental','Rental'],['Subsale Direct Listing (SSDL)','Subsale']] as const).map(([key,label]) => <button key={key} className={`ui-button ${listingKind === key ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : ''}`} aria-pressed={listingKind === key} onClick={() => { setListingKind(key); updateFilters({ projectCategory: 'All' }); }}>{label}</button>)}
          </div>
        </div>
        {loading ? <p className="p-8 text-center text-slate-500">Loading your listings…</p> : <MasterPropertyGrid listings={shownListings} filters={filters} onFilterChange={updateFilters} onViewListing={setDetail} onEditListing={row => { setEditing(row); setFormOpen(true); }} onDeleteListing={id => { void archiveListing(id); }} onUpdateField={updateField} onBatchUpdate={batchUpdate} onBatchDelete={archiveMany} sheetCategory={listingKind === 'all' ? undefined : listingKind as ProjectCategory} publicationVersion={refreshVersion}/>}
      </>}
    </main>
    {detail && <PropertyDetailsModal key={detail.id} listing={listings.find(row => row.id === detail.id) || detail} onClose={() => setDetail(null)} onEditListing={row => { setDetail(null); setEditing(row); setFormOpen(true); }} onChanged={() => setRefreshVersion(value => value + 1)} onIgnore={ignoreWarning}/>}
    <ListingFormModal isOpen={formOpen} listingToEdit={editing} onClose={() => { setFormOpen(false); setEditing(null); }} onSave={saveListing} nextId={Math.max(0, ...listings.map(row => row.id)) + 1} defaultProjectCategory={listingKind === 'all' ? 'Rental' : listingKind as ProjectCategory}/>
  </div>;
}
