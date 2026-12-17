/**
 * Databases (HyperDX's Database tab, extended): the queries the services run, and one query's
 * detail. The query is a URL key (`dbq` + `dbsys`), the page is the route under `apm/databases/`.
 */
import React from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { databasesLink, DB_QUERY_NOT_FOUND } from '../databasesLinks';
import { isQueryHash } from '../sql/dbStatement';
import { DatabaseQueryPage } from './DatabaseQueryPage';
import { DatabasesList } from './DatabasesList';

export function DatabasesPage() {
  const location = useLocation();
  const { search } = useApm();
  const hash = search.get(APM_URL.dbQuery);
  const system = search.get(APM_URL.dbSystem);
  const toList = <Navigate to={databasesLink(location.search)} replace />;
  const queryNotFound = <Navigate to={databasesLink(location.search)} replace state={{ [DB_QUERY_NOT_FOUND]: true }} />;
  return (
    <Routes>
      <Route index element={<DatabasesList />} />
      <Route
        path="query"
        element={
          hash && isQueryHash(hash) && system ? <DatabaseQueryPage hash={hash} system={system} /> : queryNotFound
        }
      />
      <Route path="*" element={toList} />
    </Routes>
  );
}
